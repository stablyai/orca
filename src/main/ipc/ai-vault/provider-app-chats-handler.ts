import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

/** Registered by both the Electron-owned and the backend-owned ai-vault groups. */
export function registerProviderAppChatsHandler(ipc: IpcHandleRegistrar): void {
  ipc.handle('aiVault:listProviderAppChats', async () => {
    const { listProviderAppChats } =
      await import('../../ai-vault/provider-app-state/provider-app-chats')
    return listProviderAppChats()
  })
}
