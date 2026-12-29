import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { on } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { isVendoredSource } from '../repository-layout/vendored-source.mjs'
import { cutSpans } from '../ratchet-baseline/strip-comments.mjs'
import { openTreeSnapshot } from '../tree-snapshot/tree-snapshot.mjs'
import { ANY_NAME } from './module-export-facts.mjs'
import { createSourceModuleResolver } from './source-module-resolver.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/
const TOOLING = /^(?:config|\.github)\//
const GUARDED = /^(?:src|mobile)\//

// Read by something this scan cannot see, or offered as a set.
const NOT_GUARDED = [
  /\.d\.[cm]?ts$|\.generated\.ts$|\.config\.[cm]?[jt]s$/,
  // Vite globs fixtures; Expo Router and Metro find routes and stubs by path.
  /\.fixture\.tsx?$|^mobile\/app\/|^mobile\/scripts\/expo-router-ctx\./,
  /lowlight-unused-all-stub\.js$/,
  // Component libraries keep every part of a primitive.
  /^src\/renderer\/src\/components\/ui\/|^mobile\/src\/ui\//,
  // Plugins import these modules' built output; Node calls the loader hooks.
  /^src\/shared\/plugins\/declarative\/(?:runtime\/orca-module|testing\/orca-testing)\.ts$/,
  /\/plugin-test-hooks\.ts$/,
  // Never run: the compiler checks them.
  /compile-fence\.ts$|\/recorder-fixture-shape\.ts$/
]

// Metro and the mobile web build swap `foo.ts` for these, so they must offer the same exports.
const PLATFORM_VARIANT = /\.(?:web|native|ios|android)(?=\.[jt]sx?$)/
const WORKERS = 4
const BATCH = 250
const FACTS_MODULE = fileURLToPath(new URL('./module-export-facts.mjs', import.meta.url))
// Worktrees of one clone sit on different commits, so keep room for several versions of the tree.
const MAX_ENTRIES = 80_000

function sourceReader(root) {
  // A listed file that becomes unreadable must still fail this check.
  const snapshot = openTreeSnapshot(root, { readMissing: readFileSync })
  return {
    has: (file) => snapshot?.has(file) || existsSync(path.join(root, file)),
    *entries(files) {
      if (snapshot) {
        yield* snapshot.entries(files)
        return
      }
      for (const file of files) {
        yield [file, readFileSync(path.join(root, file), 'utf8')]
      }
    }
  }
}

/** Untracked files count too: an import may sit in a file that is not staged yet. */
function listSourceFiles(root, sources) {
  const pathspecs = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'].map((ext) => `*.${ext}`)
  return execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--'].concat(
      pathspecs,
      'package.json',
      '**/package.json'
    ),
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .split('\0')
    .filter((file) => file && sources.has(file))
}

// Hash and parse the same text without retaining the whole checkout on cache misses.
function* missingBatches(sources, files, keys, cache) {
  let batch = []
  for (const [file, text] of sources.entries(files)) {
    const key = hash('sha256', `${path.extname(file)}\0${text}`, 'base64url')
    keys.set(file, key)
    if (!cache.get(key)) {
      batch.push([file, text])
      if (batch.length === BATCH) {
        yield batch
        batch = []
      }
    }
  }
  if (batch.length > 0) {
    yield batch
  }
}

async function parseBatches(batches, keys, cache) {
  let worker
  let replies
  try {
    for (const batch of batches) {
      if (!worker) {
        worker = new Worker(new URL('./module-export-facts-worker.mjs', import.meta.url))
        replies = on(worker, 'message', { close: ['exit'] })
      }
      worker.postMessage(batch)
      const reply = await replies.next()
      if (reply.done) {
        throw new Error('The export parser stopped before returning its batch')
      }
      const [entries] = reply.value
      for (const [file, facts] of entries) {
        if (!Array.isArray(facts) || facts.length !== 4) {
          throw new Error('The parser worker returned incompatible export facts')
        }
        cache.set(keys.get(file), facts)
      }
    }
  } finally {
    await worker?.terminate()
  }
}

function resolveFacts(file, [exports, groups, stars, comments], resolve) {
  const uses = []
  for (const [specifier, ...names] of groups) {
    const target = resolve(file, specifier)
    for (const name of names) {
      uses.push([target, name])
    }
  }
  return {
    exports: exports.map(([name, start, local = name]) => ({ name, local, start })),
    comments: comments.map(([start, end]) => ({ start, end })),
    uses,
    stars: stars.map((specifier) => resolve(file, specifier))
  }
}

/** Each file's facts, parsing only content no worktree of this clone has parsed. */
async function readFacts(root, files, resolve, sources) {
  const cache = openCloneResultCache(root, {
    name: 'module-export-facts-v4',
    shardByBase64Prefix: true,
    disableVariable: 'ORCA_MODULE_EXPORT_FACTS_CACHE',
    signature: () => analysisSignature(FACTS_MODULE, ['rolldown']),
    maxEntries: MAX_ENTRIES
  })
  const keys = new Map()
  // Workers pull from the same iterator and start only if there is a batch to parse.
  const batches = missingBatches(sources, files, keys, cache)
  await Promise.all(
    Array.from({ length: Math.min(WORKERS, availableParallelism()) }, () =>
      parseBatches(batches, keys, cache)
    )
  )
  cache.save()
  const modules = new Map()
  for (const file of files) {
    modules.set(file, resolveFacts(file, cache.get(keys.get(file)), resolve))
  }
  return modules
}

/** Every JavaScript and TypeScript file: its exports, its comments, and the files its reads resolve to. */
export async function readModuleGraph(root, sources = sourceReader(root)) {
  const listed = listSourceFiles(root, sources)
  const files = listed.filter((file) => SOURCE.test(file))
  const manifests = listed
    .filter((file) => !SOURCE.test(file))
    .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  const resolve = createSourceModuleResolver(new Set(files), manifests)
  return readFacts(root, files, resolve, sources)
}

function platformVariants(modules) {
  const variants = new Map()
  for (const file of modules.keys()) {
    const plain = file.replace(PLATFORM_VARIANT, '')
    if (plain === file) {
      continue
    }
    const base = [plain, plain.replace(/x$/, ''), `${plain}x`].find((name) => modules.has(name))
    variants.set(base, [...(variants.get(base) ?? []), file])
  }
  return variants
}

/** file -> names other files read from it. `export *` and platform variants pass a read on. */
export function readNames(modules) {
  const names = new Map([...modules.keys()].map((file) => [file, new Set()]))
  const variants = platformVariants(modules)
  const read = (file, name) => {
    const known = names.get(file)
    if (!known || known.has(name)) {
      return
    }
    known.add(name)
    for (const variant of variants.get(file) ?? []) {
      read(variant, name)
    }
    const { exports, stars } = modules.get(file)
    if (stars.length && (name === ANY_NAME || !exports.some((entry) => entry.name === name))) {
      for (const target of stars) {
        read(target, name)
      }
    }
  }
  for (const [file, { uses }] of modules) {
    for (const [target, name] of uses) {
      if (target !== file) {
        read(target, name)
      }
    }
  }
  return names
}

/** Build scripts name exports inside the source text they bundle, so any word there counts as a read. */
function wordsInTooling(sources, files) {
  const words = new Set()
  for (const [, text] of sources.entries(files.filter((name) => TOOLING.test(name)))) {
    for (const word of text.match(/[A-Za-z_$][\w$]*/g) ?? []) {
      words.add(word)
    }
  }
  return words
}

function isReadInOwnFile(text, { name, local }) {
  const word = (local ?? name).replace(/\$/g, '\\$&')
  const mentions = text.match(new RegExp(String.raw`(?<![\w$])${word}(?![\w$])`, 'g')) ?? []
  // `import { x }` with `export { x }` mentions a re-export twice.
  return mentions.length > (local === null ? 2 : 1)
}

/** Exports in src/ and mobile/ that no file reads, their own included: [{ file, name }]. */
export async function findUnusedExports(root) {
  const sources = sourceReader(root)
  const modules = await readModuleGraph(root, sources)
  const names = readNames(modules)
  const tooling = wordsInTooling(sources, [...modules.keys()])
  const pending = new Map()
  for (const [file, { exports, comments }] of modules) {
    const known = names.get(file)
    if (
      !GUARDED.test(file) ||
      isVendoredSource(file) ||
      known.has(ANY_NAME) ||
      NOT_GUARDED.some((pattern) => pattern.test(file))
    ) {
      continue
    }
    const candidates = exports.filter(({ name }) => !known.has(name) && !tooling.has(name))
    if (candidates.length > 0) {
      pending.set(file, { candidates, comments })
    }
  }
  const unused = []
  for (const [file, source] of sources.entries(pending.keys())) {
    const { candidates, comments } = pending.get(file)
    const text = cutSpans(source, comments)
    unused.push(
      ...candidates
        .filter((entry) => !isReadInOwnFile(text, entry))
        .map(({ name }) => ({ file, name }))
    )
  }
  return unused
}
