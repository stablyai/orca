import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-parser.ts
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  captureTopoJournalSessionViaWorker,
  parseTopoJournalSessionViaWorker
} from './session-scanner-topo-journal-worker'

export async function parseTopoJournalSession(args: {
=======
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { parseOrcaJournalSessionViaWorker } from './session-scanner-orca-journal-worker'

/** List metadata only; transcript consumers read journals through readOrcaJournalTranscript. */
export async function parseOrcaJournalSession(args: {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-parser.ts
  dbPath: string
  topoSessionId: string
  platform: NodeJS.Platform
  signal?: AbortSignal
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}): Promise<AiVaultSession | null> {
  throwIfAiVaultScanCancelled(args.signal)
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-parser.ts
  if (!args.messages?.active) {
    return parseTopoJournalSessionViaWorker({
      dbPath: args.dbPath,
      topoSessionId: args.topoSessionId,
      platform: args.platform,
      fullFirstUserPrompt: shouldCaptureFullFirstUserPrompt(),
      folderWorkspacePathsById: args.folderWorkspacePathsById,
      signal: args.signal
    })
  }
  const { session, messages } = await captureTopoJournalSessionViaWorker({
=======
  return parseOrcaJournalSessionViaWorker({
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-parser.ts
    dbPath: args.dbPath,
    topoSessionId: args.topoSessionId,
    platform: args.platform,
    fullFirstUserPrompt: shouldCaptureFullFirstUserPrompt(),
    folderWorkspacePathsById: args.folderWorkspacePathsById,
    signal: args.signal
  })
}
