import { hash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'

const FACTS_MODULE = fileURLToPath(new URL('./react-compiler-file-facts.mjs', import.meta.url))
const LOCAL_IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g
const MAX_ENTRIES = 40_000

/** The analysis code: the facts module and every local module it imports. */
export function analysisFiles(entry = FACTS_MODULE) {
  const files = new Set([entry])
  for (const file of files) {
    for (const [, specifier] of fs.readFileSync(file, 'utf8').matchAll(LOCAL_IMPORT)) {
      files.add(path.resolve(path.dirname(file), specifier))
    }
  }
  return [...files]
}

/** Names the cache file: whatever, besides a file's own content, decides its facts. */
function analysisSignature() {
  const { resolve } = createRequire(FACTS_MODULE)
  // The compiler's manifest pins its native binding's exact version.
  const packages = ['oxc-transform-react', 'typescript-api'].map((name) => {
    const manifest = resolve(`${name}/package.json`)
    return fs.readFileSync(manifest, 'utf8')
  })
  const bindingOverrides = Object.entries(process.env)
    .filter(([name]) => name.startsWith('NAPI_RS_'))
    .sort()
  return hash(
    'sha256',
    JSON.stringify([
      process.platform,
      process.arch,
      process.version,
      bindingOverrides,
      packages,
      analysisFiles().map((file) => fs.readFileSync(file, 'utf8'))
    ])
  )
}

export function openFactsCache(root) {
  return openCloneResultCache(root, {
    name: 'react-compiler-ratchet-v1',
    disableVariable: 'ORCA_REACT_COMPILER_RATCHET_CACHE',
    signature: analysisSignature,
    maxEntries: MAX_ENTRIES
  })
}
