import { hash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { analysisSignature } from '../../static-analysis/clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'

/** `collect(filePath, sourceText)` for each file, run only on content no worktree of this clone has audited. */
export async function collectCachedCandidates(root, files, { auditModule, options, collect }) {
  const cache = openCloneResultCache(root, {
    name: 'localization-candidates-v1',
    disableVariable: 'ORCA_LOCALIZATION_CANDIDATES_CACHE',
    signature: () => analysisSignature(auditModule, ['typescript-api']),
    maxEntries: 60_000
  })
  const optionsKey = JSON.stringify(options)
  const reports = []
  for (const filePath of files) {
    const sourceText = await fs.readFile(filePath, 'utf8')
    const file = path.relative(root, filePath).split(path.sep).join('/')
    const key = hash('sha256', `${file}\0${optionsKey}\0${sourceText}`)
    let candidates = cache.get(key)
    if (!candidates) {
      candidates = collect(filePath, sourceText)
      cache.set(key, candidates)
    }
    reports.push(...candidates)
  }
  cache.save()
  return reports
}
