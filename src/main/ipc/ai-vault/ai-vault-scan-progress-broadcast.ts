import type {
  AiVaultScanPartialSessionsUpdate,
  AiVaultScanProgressUpdate
} from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  localAiVaultScanProgress,
  onLocalAiVaultScanPartialSessions,
  onLocalAiVaultScanProgress
} from '../../ai-vault/scan-lifecycle/ai-vault-local-scan-progress'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../ai-vault/structured-sessions/structured-session-ownership'

let unsubscribeProgress: (() => void) | null = null
let unsubscribePartialSessions: (() => void) | null = null

/** Windows receive keyed changes; a late opener asks for its own scan entry. */
export function registerAiVaultScanProgressBroadcast(
  ipc: IpcHandleRegistrar,
  broadcast: (update: AiVaultScanProgressUpdate) => void,
  broadcastPartialSessions?: (update: AiVaultScanPartialSessionsUpdate) => void
): void {
  ipc.handle('aiVault:getScanProgress', (_event, scanKey: string) =>
    localAiVaultScanProgress(scanKey)
  )
  unsubscribeProgress?.()
  unsubscribeProgress = onLocalAiVaultScanProgress(broadcast)
  unsubscribePartialSessions?.()
  unsubscribePartialSessions = broadcastPartialSessions
    ? onLocalAiVaultScanPartialSessions((update) => {
        // Bind transcript rows to their chats before sending. Only the final list can deduplicate across batches.
        const { sessions } = projectStructuredAiVaultSessions(
          { sessions: update.sessions, issues: [], scannedAt: '' },
          OPENS_EVERY_STRUCTURED_CHAT,
          false
        )
        if (sessions.length) {
          broadcastPartialSessions({ ...update, sessions })
        }
      })
    : null
}
