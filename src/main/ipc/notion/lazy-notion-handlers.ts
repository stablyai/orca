import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const NOTION_IPC_CHANNELS = [
  'notion:connect',
  'notion:disconnect',
  'notion:status',
  'notion:readStatus',
  'notion:testConnection'
] as const

export function registerLazyNotionHandlers(): void {
  registerLazyIpcHandleGroup(NOTION_IPC_CHANNELS, async (ipc) => {
    const { registerNotionHandlers } = await import('./register-handlers')
    registerNotionHandlers(ipc)
  })
}
