import { createHash } from 'node:crypto'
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
  // Type-only imports count for package boundaries but not for direct child_process usage.
  const specifiersFor = (file, contents, { runtimeOnly = false } = {}) => {
    const key = createHash('sha256')
      .update(runtimeOnly ? 'runtime\0' : 'all\0')
      .update(path.extname(file))
      .update('\0')
      .update(contents)
      .digest('hex')
    const cached = cache.get(key)
    if (cached) {
      return cached
    }
    const found = parseSpecifiers(file, contents, { runtimeOnly })
    cache.set(key, found)
    return found
  }
  const processHost = checkProcessHostImports(root, sources, specifiersFor)
  const compatibility = checkCompatBoundaryImports(root, sources, specifiersFor)
  cache.save()
  return Math.max(processHost, compatibility)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main()
}
