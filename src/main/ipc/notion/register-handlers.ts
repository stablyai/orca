import type { NotionConnectArgs, NotionConnectResult } from '../../../shared/notion/notion-types'
import { connect, disconnect, getStatus, testConnection } from '../../notion/client'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerNotionHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('notion:connect', async (_event, args: NotionConnectArgs) => {
    if (typeof args?.token !== 'string') {
      const missing: NotionConnectResult = { ok: false, error: 'An integration token is required.' }
      return missing
    }
    return connect({ token: args.token })
  })
  ipc.handle('notion:disconnect', () => disconnect())
  ipc.handle('notion:status', () => getStatus())
  ipc.handle('notion:readStatus', () => getStatus())
  ipc.handle('notion:testConnection', () => testConnection())
}
