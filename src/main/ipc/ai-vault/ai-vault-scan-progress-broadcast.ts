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
    ? onLocalAiVaultScanPartialSessions(broadcastPartialSessions)
    : null
}
