import type { BrowserWindow } from 'electron'
import type { BackendRuntimeCoreIpcHostParams } from '../../../shared/backend/backend-runtime-contract'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import {
  newestLocalProjectParent,
  registerRepoFolderPickerHandlers
} from '../repos/repo-folder-picker-handlers'
import type { BackendCoreIpcForwarder } from './backend-core-ipc-forwarding'

export function registerBackendRepoPickers(
  getMainWindow: () => BrowserWindow | null,
  core: BackendCoreIpcForwarder
): void {
  registerRepoFolderPickerHandlers(getMainWindow, async (event) => {
    try {
      const repos = await core.listRepos(event)
      return Array.isArray(repos) ? newestLocalProjectParent(repos) : undefined
    } catch {
      return undefined
    }
  })
}

export function routeCatalogHostSend({
  channel,
  args,
  senderId
}: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>): boolean {
  if (channel === 'repos:changed' || channel === 'sparsePresets:changed') {
    sendToAllFullWindows(channel, ...args)
    return true
  }
  // Never let progress without a target fall through to the generic broadcast.
  return (
    senderId === null &&
    (channel === 'repos:clone-progress' || channel === 'projectGroups:scanNestedProgress')
  )
}

export function createCatalogReconnectHandler(): (connected: boolean) => void {
  let state: 'initial' | 'connected' | 'disconnected' = 'initial'
  return (connected) => {
    if (connected) {
      if (state === 'disconnected') {
        sendToAllFullWindows('repos:changed')
      }
      state = 'connected'
    } else if (state === 'connected') {
      state = 'disconnected'
    }
  }
}
