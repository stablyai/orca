import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { parseOrcaJournalSessionViaWorker } from './session-scanner-orca-journal-worker'

/** List metadata only; transcript consumers read journals through readOrcaJournalTranscript. */
export async function parseOrcaJournalSession(args: {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  signal?: AbortSignal
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
}): Promise<AiVaultSession | null> {
  throwIfAiVaultScanCancelled(args.signal)
  return parseOrcaJournalSessionViaWorker({
    dbPath: args.dbPath,
    orcaSessionId: args.orcaSessionId,
    platform: args.platform,
    fullFirstUserPrompt: shouldCaptureFullFirstUserPrompt(),
    folderWorkspacePathsById: args.folderWorkspacePathsById,
    taskFolderRootsByWorkspaceId: args.taskFolderRootsByWorkspaceId,
    signal: args.signal
  })
}
