import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultScanOptions,
  SessionFileChoice,
  SessionFileDiscovery
} from '../session-scanner-types'
import { sessionCandidatesFromDiscoveries } from '../discovery/session-scanner-candidates'
import {
  flushSessionParseCachePersist,
  sessionParseCacheLostWrites
} from '../parse-cache/session-parse-cache-persistence'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { UnlimitedSessionIndex } from './unlimited-session-index'

const UNLIMITED_PARSE_SLICE = 500

/**
 * Add the sources discovery kept whole and the scope walk, then confirm every row reached the
 * database. Returns false when a write was lost: rows reloaded from the database could be stale.
 */
export async function completeUnlimitedSessionIndex(args: {
  index: UnlimitedSessionIndex
  discoveries: SessionFileDiscovery[]
  options: AiVaultScanOptions
  lostWritesAtStart: number
  parse: (candidates: SessionFileChoice[]) => Promise<AiVaultSession[]>
  scanScope: (alreadyParsedFilePaths: ReadonlySet<string>) => Promise<AiVaultSession[]>
}): Promise<boolean> {
  const { index, options } = args
  await index.parseCodexListing()
  const candidates = await sessionCandidatesFromDiscoveries(args.discoveries, options)
  for (let start = 0; start < candidates.length; start += UNLIMITED_PARSE_SLICE) {
    index.addSessions(await args.parse(candidates.slice(start, start + UNLIMITED_PARSE_SLICE)))
  }
  index.addSessions(await args.scanScope(index.filePaths()))
  throwIfAiVaultScanCancelled(options.signal)
  await flushSessionParseCachePersist()
  if (sessionParseCacheLostWrites() !== args.lostWritesAtStart) {
    return false
  }
  await index.finish(options.signal)
  return true
}
