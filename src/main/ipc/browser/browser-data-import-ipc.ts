import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  BrowserDataImportRequest,
  BrowserDataImportResult
} from '#shared/browser/import/browser-data-import-types'
import { isChromeExtensionId } from '#shared/browser/extensions/browser-extension-url'
import { parseCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { isPlainRecord } from '#shared/validation/plain-record'

async function isRegisteredSshTarget(targetId: string): Promise<boolean> {
  const { getSshConnectionStore } = await import('../ssh/ssh')
  return getSshConnectionStore()?.getTarget(targetId) !== undefined
}

const running = new WeakMap<Electron.WebContents, Map<string, AbortController>>()

function registerImportSourceHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'browser:session:previewImportBrowser',
    async ({ sender }, family: unknown, directory: unknown) => {
      if (
        !isTrustedBrowserRenderer(sender) ||
        typeof family !== 'string' ||
        typeof directory !== 'string'
      ) {
        return {}
      }
      const { previewImportBrowser } = await import('../../browser/import/browser-import-preview')
      return previewImportBrowser(family, directory)
    }
  )
}

export function registerBrowserDataImportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('browser:session:previewImportBrowser')
    ipcMain.removeHandler('browser:session:stopImport')
    ipcMain.removeHandler('browser:session:importDataFromBrowser')
  }

  registerImportSourceHandlers(ipc)

  ipc.handle('browser:session:stopImport', ({ sender }, runId: unknown) => {
    if (isTrustedBrowserRenderer(sender) && typeof runId === 'string') {
      running.get(sender)?.get(runId)?.abort()
    }
  })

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

      const { runId, extensionIds } = args
      const tasks = running.get(event.sender) ?? new Map<string, AbortController>()
      if (
        runId !== undefined &&
        (typeof runId !== 'string' || !runId || runId.length > 128 || tasks.has(runId))
      ) {
        return { ok: false, reason: 'Invalid import ID.' }
      }
      if (
        extensionIds !== undefined &&
        (!categories.extensions ||
          !Array.isArray(extensionIds) ||
          !extensionIds.length ||
          !extensionIds.every(isChromeExtensionId))
      ) {
        return { ok: false, reason: 'Invalid extension selection.' }
      }
      const controller = new AbortController()
      if (runId) {
        tasks.set(runId, controller)
        running.set(event.sender, tasks)
      }
      const abort = (): void => controller.abort()
      event.sender.once('did-navigate', abort)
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
            runId,
            extensionIds,
            ...(sites.sites ? { sites: sites.sites } : {})
          },
          {
            renderer: event.sender,
            isRegisteredSshTarget,
            signal: controller.signal
          }
        )
      } finally {
        if (runId) {
          tasks.delete(runId)
        }
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('did-navigate', abort)
          event.sender.removeListener('destroyed', abort)
          event.sender.removeListener('render-process-gone', abort)
        }
      }
    }
  )
}
