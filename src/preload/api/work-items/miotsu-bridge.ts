import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

/** The renderer never receives a token; connect accepts one and every reply is metadata only. */
export const miotsuApi = {
  connect: (args: {
    baseUrl: string
    token: string
    account?: string
    expiresAt?: string | null
    allowLoopbackHttp?: boolean
    confirmApiOrigin?: boolean
    confirmAuthentication?: boolean
  }) => ipcRenderer.invoke('miotsu:connect', args),

  status: (args?: { account?: string }) => ipcRenderer.invoke('miotsu:status', args),

  disconnect: (args?: { installationId?: string; apiOrigin?: string; account?: string }) =>
    ipcRenderer.invoke('miotsu:disconnect', args),

  verify: (args?: { installationId?: string; apiOrigin?: string; account?: string }) =>
    ipcRenderer.invoke('miotsu:verify', args)
} satisfies PreloadApi['miotsu']
