import { hash } from 'node:crypto'
import { on } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { isVendoredSource } from '../repository-layout/vendored-source.mjs'
import { listWorkingTreeFiles } from '../ratchet-baseline/ratchet-baseline.mjs'
import { cutSpans } from '../ratchet-baseline/strip-comments.mjs'
import { openTreeSnapshot } from '../tree-snapshot/tree-snapshot.mjs'
import { ANY_NAME, packedModuleExportFacts } from './module-export-facts.mjs'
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
  // Component libraries keep their whole documented API.
  /^src\/renderer\/src\/components\/ui\/|^mobile\/src\/ui\//,
  // Our fork of a published audio package: its exports are that package's API, whether the app calls them or not.
  /^mobile\/packages\/expo-two-way-audio\/src\//,
  // Plugins import these modules' built output; Node calls the loader hooks.
  /^src\/shared\/plugins\/declarative\/(?:runtime\/orca-module|testing\/orca-testing)\.ts$/,
  /\/plugin-test-hooks\.ts$/,
  // Never run: the compiler checks them.
  /compile-fence\.ts$|\/test-support\/mount-fixture\.ts$/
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
  return listWorkingTreeFiles(root, [...pathspecs, 'package.json', '**/package.json']).filter(
    (file) => sources.has(file)
  )
}

function moduleFacts([exports, locals, imports, stars, comments]) {
  return { exports, locals, imports, stars, comments, reads: null, targets: new Set() }
}

function* missingBatches(entries, modules, cache, pendingKeys) {
  let batch = []
  for (const [file, text] of entries) {
    const key = cache && hash('sha256', `${path.extname(file)}\0${text}`, 'base64url')
    const facts = cache?.get(key)
    // Reserve the file's place before workers can return out of order.
    modules.set(file, facts && moduleFacts(facts))
    if (!facts) {
      if (cache) {
        pendingKeys.set(file, key)
      }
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

async function parseBatches(batches, accept) {
  let worker
  let replies
  try {
    for (const batch of batches) {
      // A few edits can use the parser already loaded here without starting a worker.
      if (!worker && batch.length < BATCH) {
        for (const [file, text] of batch) {
          accept(file, packedModuleExportFacts(file, text))
        }
        continue
      }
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
        if (!Array.isArray(facts) || facts.length !== 5) {
          throw new Error('The parser worker returned incompatible export facts')
        }
        accept(file, facts)
      }
    }
  } finally {
    await worker?.terminate()
  }
}

function openFactsCache(root) {
  // CI parses the full tree. Skip the in-memory cache and its content hashes too.
  if (process.env.CI) {
    return null
  }
  return openCloneResultCache(root, {
    name: 'module-export-facts-v4',
    shardByBase64Prefix: true,
    disableVariable: 'ORCA_MODULE_EXPORT_FACTS_CACHE',
    signature: () => analysisSignature(FACTS_MODULE, ['rolldown']),
    maxEntries: MAX_ENTRIES
  })
}

/** Each file's facts, parsing only content no worktree of this clone has parsed. */
async function readFacts(root, files, sources) {
  const cache = openFactsCache(root)
  const modules = new Map()
  const pendingKeys = new Map()
  const accept = (file, facts) => {
    if (cache) {
      cache.set(pendingKeys.get(file), facts)
      pendingKeys.delete(file)
    }
    modules.set(file, moduleFacts(facts))
  }
  // Workers pull from the same iterator and start only if there is a batch to parse.
  const batches = missingBatches(sources.entries(files), modules, cache, pendingKeys)
  await Promise.all(
    Array.from({ length: Math.min(WORKERS, availableParallelism()) }, () =>
      parseBatches(batches, accept)
    )
  )
  cache?.save()
  return modules
}

/** Every JavaScript and TypeScript file: its exports, its comments, and the files (`targets`) it reads. */
export async function readModuleGraph(root) {
  const sources = sourceReader(root)
  const listed = listSourceFiles(root, sources)
  const files = listed.filter((file) => SOURCE.test(file))
  const manifests = listed
    .filter((file) => !SOURCE.test(file))
    .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  const resolve = createSourceModuleResolver(new Set(files), manifests)
  const modules = await readFacts(root, files, sources)
  const variants = platformVariants(modules)
  markReadExports(modules, resolve, variants)
  return { sources, modules, variants, resolve }
}

function platformVariants(modules) {
  const variants = new Map()
  for (const file of modules.keys()) {
    const plain = file.replace(PLATFORM_VARIANT, '')
    if (plain === file) {
      continue
    }
    const base = [plain, plain.replace(/x$/, ''), `${plain}x`].find((name) => modules.has(name))
    if (base) {
      variants.set(base, [...(variants.get(base) ?? []), file])
    }
  }
  return variants
}

/** `export *` and platform variants pass a read on. */
function markReadExports(modules, resolve, variants) {
  const read = (file, name) => {
    const target = modules.get(file)
    if (!target || target.reads?.has(name)) {
      return
    }
    target.reads ??= new Set()
    target.reads.add(name)
    for (const variant of variants.get(file) ?? []) {
      read(variant, name)
    }
    const { exports, stars } = target
    if (stars.length && (name === ANY_NAME || !exports.includes(name))) {
      for (const specifier of stars) {
        read(resolve(file, specifier), name)
      }
    }
  }
  for (const [file, { imports, stars, targets }] of modules) {
    for (const specifier of stars) {
      targets.add(resolve(file, specifier))
    }
    for (const group of imports) {
      const target = resolve(file, group[0])
      if (target && target !== file) {
        targets.add(target)
        for (let i = 1; i < group.length; i++) {
          read(target, group[i])
        }
      }
    }
  }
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

function* commentSpans(offsets) {
  for (let i = 0; i < offsets.length; i += 2) {
    yield { start: offsets[i], end: offsets[i + 1] }
  }
}

const NAME_CHARACTER = /[\w$]/

function isReadInOwnFile(text, { name, local }) {
  const word = local ?? name
  // `import { x }` with `export { x }` mentions a re-export twice.
  const allowed = local === null ? 2 : 1
  if (!/^[\w$]+$/.test(word)) {
    const pattern = word.replace(/\$/g, '\\$&')
    const mentions = text.match(new RegExp(String.raw`(?<![\w$])${pattern}(?![\w$])`, 'g'))
    return (mentions?.length ?? 0) > allowed
  }
  let count = 0
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + word.length)) {
    if (
      NAME_CHARACTER.test(text.charAt(i - 1)) ||
      NAME_CHARACTER.test(text.charAt(i + word.length))
    ) {
      continue
    }
    if (++count > allowed) {
      return true
    }
  }
  return false
}

/**
 * Exports in src/ and mobile/ that no other file reads, as [{ file, name }]: `unused` ones that their own file
 * does not read either, and `ownFile` ones that it does.
 */
export function findUnreadExports({ sources, modules }) {
  const tooling = wordsInTooling(sources, [...modules.keys()])
  const pending = new Map()
  for (const [file, { exports, locals, comments, reads }] of modules) {
    if (
      !GUARDED.test(file) ||
      isVendoredSource(file) ||
      reads?.has(ANY_NAME) ||
      NOT_GUARDED.some((pattern) => pattern.test(file))
    ) {
      continue
    }
    const candidates = []
    for (const [index, name] of exports.entries()) {
      if (!reads?.has(name) && !tooling.has(name)) {
        candidates.push({ name, local: locals ? locals[index] : name })
      }
    }
    if (candidates.length > 0) {
      pending.set(file, { candidates, comments })
    }
  }
  const unused = []
  const ownFile = []
  for (const [file, source] of sources.entries(pending.keys())) {
    const { candidates, comments } = pending.get(file)
    const text = cutSpans(source, commentSpans(comments))
    for (const entry of candidates) {
      const list = isReadInOwnFile(text, entry) ? ownFile : unused
      list.push({ file, name: entry.name })
    }
  }
  return { unused, ownFile }
}
