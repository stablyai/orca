import { ipcMain } from 'electron'
import type { QuiboProviderStatus } from '../../../shared/quibo-provider-status'
import { readConfiguredModels } from '../../quibo-providers/configured-models'
import { probeLocalQwen } from '../../quibo-providers/local-qwen'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerQuiboProviderHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('quiboProviders:getStatus', async (): Promise<QuiboProviderStatus> => {
    const [models, qwen] = await Promise.all([readConfiguredModels(), probeLocalQwen()])
    return { models, qwen }
  })
}
