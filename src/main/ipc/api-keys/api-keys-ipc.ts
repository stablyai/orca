import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const API_KEYS_IPC_CHANNELS = [
  'apiKeys:getStatus',
  'apiKeys:listForSettings',
  'apiKeys:add',
  'apiKeys:update',
  'apiKeys:delete',
  'apiKeys:reveal',
  'apiKeys:copy',
  'apiKeys:listAudit'
] as const

/** Settings > API keys. The handlers load on the first call. */
export function registerLazyApiKeysHandlers(): void {
  for (const channel of API_KEYS_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(API_KEYS_IPC_CHANNELS, async (ipc) => {
    const { registerApiKeysIpcHandlers } = await import('./api-keys-ipc-handlers')
    registerApiKeysIpcHandlers(ipc)
  })
  // Why build-gated: production bundles compile this branch and its import out.
  if (import.meta.env.MODE === 'e2e') {
    void import('../../api-keys/api-keys-e2e-hook').then(({ installApiKeysE2eHook }) =>
      installApiKeysE2eHook()
    )
  }
}
