import { hash } from 'node:crypto'
import { analysisSignature } from './analysis-signature.mjs'
import { openCloneResultCache } from './clone-result-cache.mjs'

/**
 * Files with a count above zero, counting only content no worktree of this clone has counted.
 * `countIn(text, file)` must judge each file alone, with code reachable from `entry` and `packages`.
 */
export function countPerFileCached(root, { name, entry, packages, rule = '' }, sources, countIn) {
  const cache = openCloneResultCache(root, {
    name,
    disableVariable: 'ORCA_FILE_COUNTS_CACHE',
    signature: () => analysisSignature(entry, packages),
    maxEntries: 60_000
  })
  const counts = new Map()
  for (const [file, text] of sources) {
    const key = hash('sha256', `${rule}\0${file}\0${text}`, 'base64url')
    let count = cache.get(key)
    if (count === undefined) {
      count = countIn(text, file)
      cache.set(key, count)
    }
    if (count > 0) {
      counts.set(file, count)
    }
  }
  cache.save()
  return counts
}
