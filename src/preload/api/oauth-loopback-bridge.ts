import { ipcRenderer } from 'electron'
import type { OauthLoopbackApi } from '../../shared/oauth-loopback-ipc'

export const oauthLoopbackApi = {
  open: (args) => ipcRenderer.invoke('oauthLoopback:open', args),
  arm: (args) => ipcRenderer.invoke('oauthLoopback:arm', args),
  wait: (args) => ipcRenderer.invoke('oauthLoopback:wait', args),
  finish: (args) => ipcRenderer.invoke('oauthLoopback:finish', args),
  cancel: (args) => ipcRenderer.invoke('oauthLoopback:cancel', args)
} satisfies OauthLoopbackApi
