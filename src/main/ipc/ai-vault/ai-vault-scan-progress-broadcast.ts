import type { AiVaultScanProgressUpdate } from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  localAiVaultScanProgress,
  onLocalAiVaultScanProgress
} from '../../ai-vault/scan-lifecycle/ai-vault-local-scan-progress'

let unsubscribe: (() => void) | null = null

/** Windows receive keyed changes; a late opener asks for its own scan entry. */
export function registerAiVaultScanProgressBroadcast(
  ipc: IpcHandleRegistrar,
  broadcast: (update: AiVaultScanProgressUpdate) => void
): void {
  ipc.handle('aiVault:getScanProgress', (_event, scanKey: string) =>
    localAiVaultScanProgress(scanKey)
  )
  unsubscribe?.()
  unsubscribe = onLocalAiVaultScanProgress(broadcast)
}
