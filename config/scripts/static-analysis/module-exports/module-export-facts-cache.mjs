import { hash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'

const FACTS_MODULE = fileURLToPath(new URL('./module-export-facts.mjs', import.meta.url))
// The tree is about 46,000 files; the rest covers what other worktrees changed.
const MAX_ENTRIES = 70_000

/** Everything besides a file's own content that decides its facts: the scan and its parser. */
function factsSignature() {
  const parser = createRequire(FACTS_MODULE).resolve('rolldown/package.json')
  return hash(
    'sha256',
    JSON.stringify([
      process.platform,
      process.arch,
      fs.readFileSync(parser, 'utf8'),
      fs.readFileSync(FACTS_MODULE, 'utf8')
    ])
  )
}

/** Git's id for content it has not stored yet, so committing a file keeps its key. */
export function blobId(text) {
  return hash('sha1', `blob ${Buffer.byteLength(text)}\0${text}`)
}

/** The parser reads only the extension from the path, so a moved file keeps its facts. */
export function factsKey(file, blob) {
  return `${path.posix.basename(file).replace(/^[^.]*/, '')}:${blob}`
}

/** Drops what the scan never reads back and groups names by specifier: a third less to load. */
export function packFacts({ exports, uses, stars }) {
  const names = new Map()
  for (const [specifier, name] of uses) {
    names.set(specifier, (names.get(specifier) ?? new Set()).add(name))
  }
  return [
    exports.map(({ name, local }) => (local === name ? name : [name, local])),
    [...names].map(([specifier, read]) => [specifier, ...read]),
    stars
  ]
}

export function unpackFacts([exports, uses, stars]) {
  return {
    exports: exports.map((entry) =>
      typeof entry === 'string'
        ? { name: entry, local: entry }
        : { name: entry[0], local: entry[1] }
    ),
    uses: uses.flatMap(([specifier, ...names]) => names.map((name) => [specifier, name])),
    stars
  }
}

export function openModuleFactsCache(root) {
  return openCloneResultCache(root, {
    name: 'module-exports-v1',
    disableVariable: 'ORCA_MODULE_EXPORTS_CACHE',
    signature: factsSignature,
    maxEntries: MAX_ENTRIES
  })
}
