// Boost X entry validator — make.fun slug boost-x-daily-20261219-2000.
//
// Reads POSTS.json from MAKEFUN_BOT_DIR (default /bot), validates it
// strictly against the entry schema the kit expects, prints a
// deterministic summary of the four quote posts, and copies POSTS.json
// unchanged into MAKEFUN_OUTPUT_DIR when that variable is set.
//
// Node 22, standard library only. Exits 0 on a valid entry, 1 on any
// schema violation, and never touches the network: the posts were
// published from @jack428663 before this program ever ran, and the
// entry-link checker re-reads them server-side at submission time.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const SLUG = "boost-x-daily-20261219-2000";
const EXPECTED_AUTHOR = "jack428663";
const MAX_POSTS = 4;
const MIN_POSTS = 1;

// A canonical X status URL: https, host exactly x.com, one handle
// segment, the literal "status" segment, and a numeric id. Query
// strings, fragments, trailing slashes and mirror hosts are rejected
// so the entry link checker sees exactly the form it documents.
const STATUS_URL =
  /^https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/([0-9]{5,25})$/;

interface PostRef {
  url: string;
  handle: string;
  id: string;
  idBig: bigint;
}

interface ValidationReport {
  slug: string;
  author: string;
  count: number;
  posts: PostRef[];
  digest: string;
}

class EntryError extends Error {
  readonly rule: string;
  constructor(rule: string, message: string) {
    super(message);
    this.rule = rule;
  }
}

function fail(rule: string, message: string): never {
  throw new EntryError(rule, message);
}

function parsePost(raw: unknown, index: number): PostRef {
  if (typeof raw !== "string") {
    fail("posts_type", `posts[${index}] must be a string URL`);
  }
  const url = raw as string;
  if (url !== url.trim()) {
    fail("posts_whitespace", `posts[${index}] has surrounding whitespace`);
  }
  const match = STATUS_URL.exec(url);
  if (!match) {
    fail(
      "posts_canonical",
      `posts[${index}] is not a canonical https://x.com/<handle>/status/<id> URL: ${url}`,
    );
  }
  const handle = match[1];
  const id = match[2];
  if (handle.toLowerCase() !== EXPECTED_AUTHOR) {
    fail(
      "posts_author",
      `posts[${index}] author @${handle} is not the entry author @${EXPECTED_AUTHOR}`,
    );
  }
  if (id.length > 1 && id.startsWith("0")) {
    fail("posts_id", `posts[${index}] status id has a leading zero: ${id}`);
  }
  return { url, handle, id, idBig: BigInt(id) };
}

function validateDocument(doc: unknown): PostRef[] {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    fail(
      "root_object",
      'POSTS.json must be an object of the form { "posts": [...] }, not a bare list',
    );
  }
  const keys = Object.keys(doc as Record<string, unknown>);
  if (keys.length !== 1 || keys[0] !== "posts") {
    fail(
      "root_keys",
      `POSTS.json must contain exactly one key, "posts"; found: ${keys.join(", ") || "(none)"}`,
    );
  }
  const posts = (doc as Record<string, unknown>).posts;
  if (!Array.isArray(posts)) {
    fail("posts_array", '"posts" must be an array of status URLs');
  }
  if (posts.length < MIN_POSTS || posts.length > MAX_POSTS) {
    fail(
      "posts_count",
      `entry must name between ${MIN_POSTS} and ${MAX_POSTS} posts; found ${posts.length}`,
    );
  }
  const parsed = posts.map((raw, i) => parsePost(raw, i));

  const seenIds = new Set<string>();
  for (const post of parsed) {
    if (seenIds.has(post.id)) {
      fail("posts_distinct", `duplicate status id in entry: ${post.id}`);
    }
    seenIds.add(post.id);
  }
  const seenUrls = new Set<string>();
  for (const post of parsed) {
    if (seenUrls.has(post.url)) {
      fail("posts_distinct", `duplicate post URL in entry: ${post.url}`);
    }
    seenUrls.add(post.url);
  }
  return parsed;
}

function digestOf(posts: PostRef[]): string {
  // Deterministic across runs and machines: hash the slug plus the
  // post URLs in file order, one per line, with a trailing newline.
  const hash = createHash("sha256");
  hash.update(SLUG + "\n", "utf8");
  for (const post of posts) hash.update(post.url + "\n", "utf8");
  return hash.digest("hex");
}

function summarise(posts: PostRef[]): ValidationReport {
  return {
    slug: SLUG,
    author: EXPECTED_AUTHOR,
    count: posts.length,
    posts,
    digest: digestOf(posts),
  };
}

function renderReport(report: ValidationReport): string {
  const lines: string[] = [];
  lines.push(`make.fun Boost X entry — ${report.slug}`);
  lines.push(`bounty: https://make.fun/bounty/${report.slug}`);
  lines.push(`author: @${report.author}`);
  lines.push(`posts: ${report.count} of at most ${MAX_POSTS}`);
  report.posts.forEach((post, i) => {
    lines.push(`  ${i + 1}. ${post.url} (id ${post.id})`);
  });
  // Chronology check is informational only: status ids grow over
  // time, so a strictly increasing run means the file lists the
  // quotes in publication order, which is how they were posted.
  let increasing = true;
  for (let i = 1; i < report.posts.length; i++) {
    if (report.posts[i].idBig <= report.posts[i - 1].idBig) {
      increasing = false;
    }
  }
  lines.push(`publication order: ${increasing ? "increasing" : "not increasing"}`);
  lines.push(`sha256: ${report.digest}`);
  lines.push("entry valid");
  return lines.join("\n") + "\n";
}

function main(): number {
  const botDir = process.env.MAKEFUN_BOT_DIR ?? "/bot";
  const postsPath = join(botDir, "POSTS.json");

  let text: string;
  try {
    text = readFileSync(postsPath, "utf8");
  } catch (err) {
    console.error(`cannot read ${postsPath}: ${(err as Error).message}`);
    return 1;
  }

  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    console.error(`POSTS.json is not valid JSON: ${(err as Error).message}`);
    return 1;
  }

  let posts: PostRef[];
  try {
    posts = validateDocument(doc);
  } catch (err) {
    if (err instanceof EntryError) {
      console.error(`invalid entry [${err.rule}]: ${err.message}`);
    } else {
      console.error(`invalid entry: ${(err as Error).message}`);
    }
    return 1;
  }

  const report = summarise(posts);
  process.stdout.write(renderReport(report));

  const outDir = process.env.MAKEFUN_OUTPUT_DIR;
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    // Copy the entry file byte-for-byte: the checker compares what
    // was submitted with what the repository holds, so reformatting
    // here would only invite a mismatch.
    writeFileSync(join(outDir, "POSTS.json"), text, "utf8");
  }
  return 0;
}

process.exitCode = main();
