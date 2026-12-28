import { hash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import {
  collectProcessHostSources,
  main as checkProcessHostImports,
  mayImportProcessHost
} from './check-process-host-imports.mjs'
import {
  main as checkCompatBoundaryImports,
  compatSourceFilter
} from './check-compat-boundary-imports.mjs'
import { collectModuleSpecifiers } from '../module-requests/static-module-specifiers.mjs'

const SPECIFIERS_MODULE = fileURLToPath(
  new URL('../module-requests/static-module-specifiers.mjs', import.meta.url)
)

export function main(
  root = process.cwd(),
  { collectSources = collectProcessHostSources, parseSpecifiers = collectModuleSpecifiers } = {}
) {
  const mayImportCompat = compatSourceFilter()
  const sources = collectSources(
    root,
    (file, text) => mayImportProcessHost(file, text) || mayImportCompat(file, text)
  )
  const cache = openCloneResultCache(root, {
    name: 'module-specifiers-v1',
    disableVariable: 'ORCA_MODULE_SPECIFIERS_CACHE',
    signature: () => analysisSignature(SPECIFIERS_MODULE, ['typescript-api']),
    maxEntries: 40_000
  })
  // These results belong only to this immutable source inventory and this invocation.
  const specifiers = new Map()
  const specifiersFor = (file, contents) => {
    if (!specifiers.has(file)) {
      const key = hash('sha256', `${path.extname(file)}\0${contents}`)
      let found = cache.get(key)
      if (!found) {
        found = parseSpecifiers(file, contents)
        cache.set(key, found)
      }
      specifiers.set(file, found)
    }
    return specifiers.get(file)
  }
  const processHost = checkProcessHostImports(root, sources, specifiersFor)
  const compatibility = checkCompatBoundaryImports(root, sources, specifiersFor)
  cache.save()
  return Math.max(processHost, compatibility)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main()
}
