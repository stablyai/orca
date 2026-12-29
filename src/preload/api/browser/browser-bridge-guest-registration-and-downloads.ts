import type { BrowserFrameSpellingSelection } from '#shared/browser/guest-lifecycle/browser-guest-events'
import type { BrowserPageAudioMuteArgs } from './browser-tab-audio-api'
import { browserGuestDiscardApi } from './browser-bridge-guest-discard'
import type { BrowserGuestMetadata } from '../../../shared/browser/guest-lifecycle/browser-guest-metadata'
import type { BrowserDevToolsDockBounds } from '../../../shared/browser/devtools/browser-devtools-dock'
import { ipcRenderer } from 'electron'
import { trackClipboardWrite } from '../clipboard-write-revision'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { BrowserViewportOverride } from '../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserWebAuthnAccountRequest,
  BrowserWebAuthnAccountResponse
} from '../../../shared/browser/prompts/browser-webauthn-account'
import type {
  BrowserLocalPagePrompt,
  BrowserPagePromptResponse,
  BrowserPagePromptResult
} from '../../../shared/browser/prompts/browser-page-prompt'
import { readBrowserClientHostIdArgument } from '../../../shared/browser/client-hosting/browser-client-host-id-argument'
import { browserClientPageRendererRequests } from '../../renderer/renderer-runtime'
import type { PreloadApi } from '../../api-types'

export const browserGuestRegistrationAndDownloadsApi = {
  ...browserGuestDiscardApi,
  onClientPageGuestDestroyed: (callback: (webContentsId: number) => void): (() => void) =>
    subscribeToIpc('browser:clientPageGuestDestroyed', (_event, id: number) => callback(id)),
  onClientPageRendererRequest: browserClientPageRendererRequests.subscribe,
  readClientHostId: (): string | null => readBrowserClientHostIdArgument(process.argv),
  getGuestMetadata: (args: {
    browserPageId: string
    webContentsId: number
  }): Promise<BrowserGuestMetadata | null | undefined> =>
    ipcRenderer.invoke('browser:getGuestMetadata', args),
  onGuestMetadata: (callback: (state: BrowserGuestMetadata) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: BrowserGuestMetadata): void =>
      callback(state)
    return subscribeToIpc('browser:guest-metadata', listener)
  },
  registerGuest: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }): Promise<boolean> => ipcRenderer.invoke('browser:registerGuest', args),
  isGuestRegistered: (args: { browserPageId: string; webContentsId: number }): Promise<boolean> =>
    ipcRenderer.invoke('browser:isGuestRegistered', args),
  repairGuestRegistration: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }): Promise<boolean> => ipcRenderer.invoke('browser:repairGuestRegistration', args),
  unregisterGuest: (args: {
    browserPageId: string
    webContentsId?: number
    replacement?: boolean
  }): Promise<void> => ipcRenderer.invoke('browser:unregisterGuest', args),
  onWebAuthnAccountRequest: (
    callback: (request: BrowserWebAuthnAccountRequest) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: BrowserWebAuthnAccountRequest
    ): void => callback(request)
    return subscribeToIpc('browser:webauthn-account-requested', listener)
  },
  onWebAuthnAccountRequestClosed: (
    callback: (event: { requestId: string }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { requestId: string }): void =>
      callback(data)
    return subscribeToIpc('browser:webauthn-account-request-closed', listener)
  },
  respondWebAuthnAccount: (response: BrowserWebAuthnAccountResponse): Promise<boolean> =>
    ipcRenderer.invoke('browser:respondWebAuthnAccount', response),
  onPagePromptRequest: (callback: (request: BrowserLocalPagePrompt) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: BrowserLocalPagePrompt): void =>
      callback(request)
    return subscribeToIpc('browser:page-prompt-requested', listener)
  },
  onPagePromptClosed: (callback: (event: { requestId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { requestId: string }): void =>
      callback(data)
    return subscribeToIpc('browser:page-prompt-closed', listener)
  },
  respondPagePrompt: (response: BrowserPagePromptResponse): Promise<BrowserPagePromptResult> =>
    ipcRenderer.invoke('browser:respondPagePrompt', response),
  openStreamedExternalAppLink: (url: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:openStreamedExternalAppLink', url),
  openDevTools: (args: {
    browserPageId: string
    inspectAt?: { x: number; y: number }
    detach?: boolean
  }): Promise<boolean> => ipcRenderer.invoke('browser:openDevTools', args),
  closeDevTools: (args: { browserPageId: string }): Promise<void> =>
    ipcRenderer.invoke('browser:closeDevTools', args),
  setDevToolsDockBounds: (args: {
    browserPageId: string
    bounds: BrowserDevToolsDockBounds | null
    snapshot?: boolean
  }): Promise<string | null> => ipcRenderer.invoke('browser:setDevToolsDockBounds', args),
  onDevToolsDockChanged: (
    callback: (event: { browserPageId: string; docked: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; docked: boolean }
    ): void => callback(data)
    return subscribeToIpc('browser:devToolsDockChanged', listener)
  },
  replaceFrameMisspelling: (args: BrowserFrameSpellingSelection): Promise<void> =>
    ipcRenderer.invoke('browser:replaceFrameMisspelling', args),
  addWordToDictionary: (args: { browserPageId: string; word: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:addWordToDictionary', args),
  copyImageAt: (args: {
    browserPageId: string
    point: { x: number; y: number }
  }): Promise<boolean> => trackClipboardWrite(ipcRenderer.invoke('browser:copyImageAt', args)),
  insertDictationText: (args: { browserPageId: string; text: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:insertDictationText', args),
  setViewportOverride: (args: {
    browserPageId: string
    override: BrowserViewportOverride | null
    reapplyOnLoad?: boolean
  }): Promise<boolean> => ipcRenderer.invoke('browser:setViewportOverride', args),
  setPageAudioMuted: (args: BrowserPageAudioMuteArgs): Promise<boolean> =>
    ipcRenderer.invoke('browser:setPageAudioMuted', args),
  reportViewportScrollState: (args: {
    browserPageId: string
    state: {
      scrollLeft: number
      scrollTop: number
      maxScrollLeft: number
      maxScrollTop: number
    }
  }): void => ipcRenderer.send('browser:reportViewportScrollState', args),
  setAnnotationViewportBridge: (args): Promise<boolean> =>
    ipcRenderer.invoke('browser:setAnnotationViewportBridge', args),
  onGuestLoadFailed: (
    callback: (args: {
      browserPageId: string
      loadError: { code: number; description: string; validatedUrl: string }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        loadError: { code: number; description: string; validatedUrl: string }
      }
    ) => callback(data)
    return subscribeToIpc('browser:guest-load-failed', listener)
  },
  onCertificateFailureChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:certificate-failure-changed', listener)
  },
  onAudioStateChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:audio-state-changed', listener)
  },
  onAudioMutedChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:audio-muted-changed', listener)
  },
  proceedCertificate: (args) => ipcRenderer.invoke('browser:proceedCertificate', args),
  onPermissionDenied: (
    callback: (event: { browserPageId: string; permission: string; origin: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; permission: string; origin: string }
    ) => callback(data)
    return subscribeToIpc('browser:permission-denied', listener)
  },
  onPopup: (
    callback: (event: {
      browserPageId: string
      origin: string
      action: 'opened-in-orca' | 'opened-external' | 'blocked'
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        origin: string
        action: 'opened-in-orca' | 'opened-external' | 'blocked'
      }
    ) => callback(data)
    return subscribeToIpc('browser:popup', listener)
  },
  onDownloadRequested: (
    callback: (event: {
      browserPageId: string
      downloadId: string
      origin: string
      filename: string
      totalBytes: number | null
      mimeType: string | null
      savePath: string
      status: 'downloading'
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        downloadId: string
        origin: string
        filename: string
        totalBytes: number | null
        mimeType: string | null
        savePath: string
        status: 'downloading'
      }
    ) => callback(data)
    return subscribeToIpc('browser:download-requested', listener)
  },
  onDownloadProgress: (
    callback: (event: {
      browserPageId?: string
      downloadId: string
      receivedBytes: number
      totalBytes: number | null
      state: 'progressing' | 'interrupted' | null
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId?: string
        downloadId: string
        receivedBytes: number
        totalBytes: number | null
        state: 'progressing' | 'interrupted' | null
      }
    ) => callback(data)
    return subscribeToIpc('browser:download-progress', listener)
  },
  onDownloadFinished: (
    callback: (event: {
      browserPageId?: string
      downloadId: string
      status: 'completed' | 'canceled' | 'failed'
      savePath: string | null
      remoteDestination?: { workspaceRelativePath: string; hostLabel: string }
      error: string | null
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId?: string
        downloadId: string
        status: 'completed' | 'canceled' | 'failed'
        savePath: string | null
        remoteDestination?: { workspaceRelativePath: string; hostLabel: string }
        error: string | null
      }
    ) => callback(data)
    return subscribeToIpc('browser:download-finished', listener)
  }
} satisfies Partial<PreloadApi['browser']>
