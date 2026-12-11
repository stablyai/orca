import { ipcRenderer } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL,
  BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL,
  BROWSER_PASSKEY_REQUEST_LIST_CHANNEL,
  type BrowserPasskeyRequestChangedEvent
} from '../../../shared/browser/prompts/browser-passkey-request'
import type { PreloadApi } from '../../api-types'

export const browserPasskeyRequestsApi = {
  onPasskeyRequestChanged: (
    callback: (event: BrowserPasskeyRequestChangedEvent) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: BrowserPasskeyRequestChangedEvent
    ): void => callback(data)
    ipcRenderer.on(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, listener)
  },
  listPasskeyRequests: (): Promise<BrowserPasskeyRequestChangedEvent[]> =>
    ipcRenderer.invoke(BROWSER_PASSKEY_REQUEST_LIST_CHANNEL),
  cancelPasskeyRequest: (args: { browserPageId: string; requestId?: number }): Promise<boolean> =>
    ipcRenderer.invoke(BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL, args)
} satisfies Partial<PreloadApi['browser']>
