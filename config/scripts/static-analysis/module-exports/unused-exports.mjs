import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { isVendoredSource } from '../repository-layout/vendored-source.mjs'
import { cutComments } from '../ratchet-baseline/strip-comments.mjs'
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

/** Untracked files count too: an import may sit in a file that is not staged yet. */
function listSourceFiles(root) {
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
    .filter((file) => file && existsSync(path.join(root, file)))
}

/** Takes each file's text: a second read could see content other than its cache key's. */
async function computeFacts(files) {
  const facts = new Map()
  let next = 0
  const run = () =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./module-export-facts-worker.mjs', import.meta.url))
      const send = () => {
        if (next >= files.length) {
          resolve(worker.terminate())
          return
        }
        worker.postMessage(files.slice(next, (next += BATCH)))
      }
      worker.on('error', reject)
      worker.on('message', (entries) => {
        for (const [file, value] of entries) {
          facts.set(file, value)
        }
        send()
      })
      send()
    })
  await Promise.all(Array.from({ length: Math.min(WORKERS, availableParallelism()) }, run))
  return facts
}

// The whole cache is read at once and dropped past a size limit, so names are stored once per specifier.
function packFacts({ exports, uses, stars, comments }) {
  const names = new Map()
  for (const [specifier, name] of uses) {
    names.set(specifier, (names.get(specifier) ?? new Set()).add(name))
  }
  return [
    exports.map(({ name, local, start }) =>
      local === name ? [name, start] : [name, start, local]
    ),
    [...names].map(([specifier, used]) => [specifier, ...used]),
    stars,
    comments.map(({ start, end }) => [start, end])
  ]
}

function unpackFacts([exports, uses, stars, comments]) {
  return {
    exports: exports.map(([name, start, local = name]) => ({ name, local, start })),
    uses: uses.flatMap(([specifier, ...names]) => names.map((name) => [specifier, name])),
    stars,
    comments: comments.map(([start, end]) => ({ start, end }))
  }
}

/** Each file's facts, parsing only content no worktree of this clone has parsed. */
async function readFacts(root, files) {
  const cache = openCloneResultCache(root, {
    name: 'module-export-facts-v4',
    disableVariable: 'ORCA_MODULE_EXPORT_FACTS_CACHE',
    signature: () => analysisSignature(FACTS_MODULE, ['rolldown']),
    maxEntries: MAX_ENTRIES
  })
  // The parser picks its grammar by extension.
  const keys = new Map()
  const missing = []
  for (const file of files) {
    const text = readFileSync(path.join(root, file), 'utf8')
    const key = hash('sha256', `${path.extname(file)}\0${text}`, 'base64url')
    keys.set(file, key)
    if (!cache.get(key)) {
      missing.push([file, text])
    }
  }
  for (const [file, facts] of missing.length > 0 ? await computeFacts(missing) : []) {
    cache.set(keys.get(file), packFacts(facts))
  }
  cache.save()
  return new Map(files.map((file) => [file, unpackFacts(cache.get(keys.get(file)))]))
}

/** Every JavaScript and TypeScript file: its exports, its comments, and the files its reads resolve to. */
export async function readModuleGraph(root) {
  const listed = listSourceFiles(root)
  const files = listed.filter((file) => SOURCE.test(file))
  const manifests = listed
    .filter((file) => !SOURCE.test(file))
    .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  const resolve = createSourceModuleResolver(new Set(files), manifests)
  const modules = new Map()
  for (const [file, { exports, comments, uses, stars }] of await readFacts(root, files)) {
    modules.set(file, {
      exports,
      comments,
      uses: uses.map(([specifier, name]) => [resolve(file, specifier), name]),
      stars: stars.map((specifier) => resolve(file, specifier))
    })
  }
  return modules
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
    if (name === ANY_NAME || !exports.some((entry) => entry.name === name)) {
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
function wordsInTooling(root, files) {
  const words = new Set()
  for (const file of files.filter((name) => TOOLING.test(name))) {
    for (const word of readFileSync(path.join(root, file), 'utf8').match(/[A-Za-z_$][\w$]*/g) ??
      []) {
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
  const modules = await readModuleGraph(root)
  const names = readNames(modules)
  const tooling = wordsInTooling(root, [...modules.keys()])
  const unused = []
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
    if (candidates.length === 0) {
      continue
    }
    const text = cutComments(readFileSync(path.join(root, file), 'utf8'), comments)
    unused.push(
      ...candidates
        .filter((entry) => !isReadInOwnFile(text, entry))
        .map(({ name }) => ({ file, name }))
    )
  }
  return unused
}
