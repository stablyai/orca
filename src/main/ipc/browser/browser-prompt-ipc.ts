import { ipcMain } from 'electron'
import type { BrowserWebAuthnAccountResponse } from '../../../shared/browser/prompts/browser-webauthn-account'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL,
  BROWSER_PASSKEY_REQUEST_LIST_CHANNEL,
  type BrowserPasskeyRequestChangedEvent
} from '../../../shared/browser/prompts/browser-passkey-request'
import type {
  BrowserPagePromptResponse,
  BrowserPagePromptResult
} from '../../../shared/browser/prompts/browser-page-prompt'
import {
  cancelBrowserPasskeyRequestsForPage,
  listBrowserPasskeyRequestsForRenderer
} from '../../browser/webauthn/browser-passkey-requests'
import { respondToBrowserWebAuthnAccountRequest } from '../../browser/webauthn/browser-webauthn-account-picker'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

export function registerBrowserPromptHandlers(): void {
  ipcMain.removeHandler('browser:respondWebAuthnAccount')
  ipcMain.removeHandler(BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL)
  ipcMain.removeHandler(BROWSER_PASSKEY_REQUEST_LIST_CHANNEL)
  ipcMain.removeHandler('browser:respondPagePrompt')
  ipcMain.removeHandler('browser:openStreamedExternalAppLink')

  ipcMain.handle(
    'browser:respondWebAuthnAccount',
    (event, response: BrowserWebAuthnAccountResponse): boolean => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      return respondToBrowserWebAuthnAccountRequest(event.sender, response)
    }
  )

  ipcMain.handle(
    BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL,
    (event, args: { browserPageId?: unknown; requestId?: unknown } | undefined): boolean => {
      if (!isTrustedBrowserRenderer(event.sender) || typeof args?.browserPageId !== 'string') {
        return false
      }
      if (args.requestId !== undefined && typeof args.requestId !== 'number') {
        return false
      }
      return cancelBrowserPasskeyRequestsForPage(event.sender, args.browserPageId, args.requestId)
    }
  )

  ipcMain.handle(
    BROWSER_PASSKEY_REQUEST_LIST_CHANNEL,
    (event): BrowserPasskeyRequestChangedEvent[] => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return []
      }
      return listBrowserPasskeyRequestsForRenderer(event.sender)
    }
  )

  ipcMain.handle(
    'browser:respondPagePrompt',
    async (event, response: BrowserPagePromptResponse): Promise<BrowserPagePromptResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return 'rejected'
      }
      const { respondToBrowserPagePrompt } =
        await import('../../browser/guest-lifecycle/prompts/browser-page-prompts')
      return respondToBrowserPagePrompt(event.sender, response)
    }
  )

  ipcMain.handle(
    'browser:openStreamedExternalAppLink',
    async (event, rawUrl: unknown): Promise<boolean> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      const { openStreamedBrowserExternalAppLink } =
        await import('../../browser/guest-lifecycle/prompts/browser-external-app-launch')
      return openStreamedBrowserExternalAppLink(rawUrl)
    }
  )
}
