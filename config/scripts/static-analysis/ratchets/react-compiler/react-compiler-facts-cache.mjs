import { fileURLToPath } from 'node:url'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'

export const FACTS_MODULE = fileURLToPath(
  new URL('./react-compiler-file-facts.mjs', import.meta.url)
)
const MAX_ENTRIES = 40_000

export function openFactsCache(root) {
  return openCloneResultCache(root, {
    name: 'react-compiler-ratchet-v1',
    disableVariable: 'ORCA_REACT_COMPILER_RATCHET_CACHE',
    signature: () => analysisSignature(FACTS_MODULE, ['oxc-transform-react', 'typescript-api']),
    maxEntries: MAX_ENTRIES,
    shardByBase64Prefix: true
  })
}
