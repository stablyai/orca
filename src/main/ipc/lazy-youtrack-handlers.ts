import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import { installYouTrackInsecureTlsFetch } from '../host/electron-youtrack-insecure-tls'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const YOUTRACK_IPC_CHANNELS = [
  'youtrack:connect',
  'youtrack:addComment',
  'youtrack:setState',
  'youtrack:getProjectFields',
  'youtrack:updateField',
  'youtrack:status',
  'youtrack:testConnection',
  'youtrack:disconnect',
  'youtrack:listIssues',
  'youtrack:getIssue',
  'youtrack:getComments',
  'youtrack:getStateOptions',
  'youtrack:listProjects',
  'youtrack:updateText',
  'youtrack:createIssue'
] as const

export function registerLazyYouTrackHandlers(
  resolveNetworkProxySettings: () => NetworkProxySettings
): void {
  installYouTrackInsecureTlsFetch(resolveNetworkProxySettings)
  registerLazyIpcHandleGroup(YOUTRACK_IPC_CHANNELS, async (ipc) => {
    const { registerYouTrackHandlers } = await import('./youtrack')
    registerYouTrackHandlers(ipc)
  })
}
