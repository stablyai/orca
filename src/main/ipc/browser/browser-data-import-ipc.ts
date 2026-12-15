import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  BrowserDataImportRequest,
  BrowserDataImportResult
} from '../../../shared/browser/import/browser-data-import-types'
import { parseCookieImportSites } from '../../../shared/browser/cookies/cookie-import-sites'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

async function isRegisteredSshTarget(targetId: string): Promise<boolean> {
  const { getSshConnectionStore } = await import('../ssh/ssh')
  return getSshConnectionStore()?.getTarget(targetId) !== undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function registerBrowserDataImportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('browser:session:importDataFromBrowser')
  }

  ipc.handle(
    'browser:session:importDataFromBrowser',
    async (event, args: BrowserDataImportRequest): Promise<BrowserDataImportResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      if (
        !isPlainRecord(args) ||
        typeof args.profileId !== 'string' ||
        !args.profileId ||
        typeof args.browserFamily !== 'string' ||
        !args.browserFamily ||
        (args.browserProfile !== undefined && typeof args.browserProfile !== 'string') ||
        !isPlainRecord(args.categories)
      ) {
        return { ok: false, reason: 'Invalid browser import request.' }
      }
      if (
        args.sshTargetId !== undefined &&
        (typeof args.sshTargetId !== 'string' || args.sshTargetId.length === 0)
      ) {
        return { ok: false, reason: 'Invalid SSH target.' }
      }

      const rawCategories = args.categories
      if (
        typeof rawCategories.passwords !== 'boolean' ||
        typeof rawCategories.cookies !== 'boolean' ||
        typeof rawCategories.history !== 'boolean' ||
        typeof rawCategories.extensions !== 'boolean'
      ) {
        return { ok: false, reason: 'Invalid browser import request.' }
      }
      const categories = {
        passwords: rawCategories.passwords,
        cookies: rawCategories.cookies,
        history: rawCategories.history,
        extensions: rawCategories.extensions
      }
      if (
        !categories.passwords &&
        !categories.cookies &&
        !categories.history &&
        !categories.extensions
      ) {
        return { ok: false, reason: 'Select at least one data category to import.' }
      }

      const sites = parseCookieImportSites(args.sites)
      if (!sites.ok) {
        return { ok: false, reason: sites.reason }
      }

      const controller = new AbortController()
      const abort = (): void => controller.abort()
      event.sender.once('destroyed', abort)
      event.sender.once('render-process-gone', abort)
      try {
        const { importBrowserDataFromBrowser } =
          await import('../../browser/import/import-browser-data')
        return await importBrowserDataFromBrowser(
          {
            profileId: args.profileId,
            browserFamily: args.browserFamily,
            browserProfile: args.browserProfile,
            sshTargetId: args.sshTargetId,
            categories,
            ...(sites.sites ? { sites: sites.sites } : {})
          },
          {
            renderer: event.sender,
            isRegisteredSshTarget,
            signal: controller.signal
          }
        )
      } finally {
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('destroyed', abort)
          event.sender.removeListener('render-process-gone', abort)
        }
      }
    }
  )
}
