import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import type { InstalledImportRun } from '../../browser/import/browser-import-run'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  BrowserDataImportRequest,
  BrowserDataImportResult,
  BrowserImportFileChoice,
  BrowserImportFolderChoice,
  BrowserImportFolderCounts,
  BrowserImportFolderPreview
} from '#shared/browser/import/browser-data-import-types'
import { isChromeExtensionId } from '#shared/browser/extensions/browser-extension-url'
import { parseCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import {
  beginImportChoice,
  releaseImportSelection,
  retainImportSelection
} from '../../browser/import/browser-import-selection'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { isPlainRecord } from '#shared/validation/plain-record'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { translateMain } from '../../i18n/main-i18n'

async function isRegisteredSshTarget(targetId: string): Promise<boolean> {
  const { getSshConnectionStore } = await import('../ssh/ssh')
  return getSshConnectionStore()?.getTarget(targetId) !== undefined
}

const running = new WeakMap<Electron.WebContents, Map<string, AbortController>>()

function importStepError(
  { runId, sourceStep, browserFamily, categories, extensionIds }: BrowserDataImportRequest,
  tasks: ReadonlyMap<string, AbortController>
): string | undefined {
  if (
    runId !== undefined &&
    (typeof runId !== 'string' || !runId || runId.length > 128 || tasks.has(runId))
  ) {
    return 'Invalid import ID.'
  }
  if (
    sourceStep !== undefined &&
    (!runId ||
      (sourceStep !== 'first' && sourceStep !== 'next' && sourceStep !== 'last') ||
      browserFamily === 'folder' ||
      browserFamily === 'file')
  ) {
    return 'Invalid browser import step.'
  }
  if (
    extensionIds !== undefined &&
    (!categories.extensions ||
      !Array.isArray(extensionIds) ||
      !extensionIds.length ||
      !extensionIds.every(isChromeExtensionId))
  ) {
    return 'Invalid extension selection.'
  }
  return undefined
}

function registerImportFolderHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'browser:session:chooseImportFolder',
    async (
      { sender },
      profileId: unknown,
      path?: unknown,
      requestId?: unknown
    ): Promise<BrowserImportFolderChoice> => {
      if (
        !isTrustedBrowserRenderer(sender) ||
        typeof profileId !== 'string' ||
        (requestId !== undefined &&
          (typeof requestId !== 'string' || !requestId || requestId.length > 128)) ||
        !browserSessionRegistry.getProfile(profileId)
      ) {
        return { status: 'unreadable' }
      }
      const options: OpenDialogOptions = {
        title: translateMain(
          'native.dialog.browserProfileFolder',
          'Choose a browser profile folder'
        ),
        properties: ['openDirectory', 'showHiddenFiles', 'dontAddToRecent']
      }
      const choice = beginImportChoice(sender, requestId)
      try {
        if (path !== undefined) {
          if (typeof path !== 'string') {
            return { status: 'invalid-path' }
          }
          if (/^(?:chrome|about|brave|edge|vivaldi):/i.test(path.trim())) {
            return { status: 'address' }
          }
          const { pastedProfilePath } =
            await import('../../browser/import/browser-import-folder-discovery')
          const directory = pastedProfilePath(path)
          if (!directory) {
            return { status: 'invalid-path' }
          }
          const { selectImportFolder } = await import('../../browser/import/browser-import-folder')
          return await selectImportFolder(sender, profileId, directory, choice.signal)
        }
        const parent = BrowserWindow.fromWebContents(sender)
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        if (
          choice.signal.aborted ||
          result.canceled ||
          !result.filePaths[0] ||
          sender.isDestroyed() ||
          !isTrustedBrowserRenderer(sender)
        ) {
          return { status: 'canceled' }
        }
        const { selectImportFolder } = await import('../../browser/import/browser-import-folder')
        return await selectImportFolder(sender, profileId, result.filePaths[0], choice.signal)
      } catch {
        return { status: choice.signal.aborted ? 'canceled' : 'unreadable' }
      } finally {
        choice.finish()
      }
    }
  )
  ipc.handle(
    'browser:session:previewImportFolder',
    async (
      { sender },
      id: unknown,
      mode?: unknown
    ): Promise<BrowserImportFolderPreview | BrowserImportFolderCounts> => {
      if (!isTrustedBrowserRenderer(sender) || typeof id !== 'string') {
        return { historyCount: 0, extensionCount: 0, extensions: [], issue: 'expired' }
      }
      const folder = await import('../../browser/import/browser-import-folder')
      return mode === 'counts'
        ? folder.previewImportFolderCounts(sender, id)
        : folder.previewImportFolder(sender, id, mode === 'allow-pending' ? mode : 'review')
    }
  )
}

function registerImportSourceHandlers(ipc: IpcHandleRegistrar): void {
  registerImportFolderHandlers(ipc)
  ipc.handle(
    'browser:session:previewImportBrowser',
    async (
      { sender },
      family: unknown,
      directory: unknown,
      mode?: unknown,
      requestId?: unknown
    ) => {
      if (
        !isTrustedBrowserRenderer(sender) ||
        typeof family !== 'string' ||
        typeof directory !== 'string' ||
        (requestId !== undefined &&
          (typeof requestId !== 'string' ||
            !requestId.startsWith('preview:') ||
            requestId.length > 128))
      ) {
        return {}
      }
      const controller = new AbortController()
      const release = retainImportSelection(sender, requestId ? [requestId] : [], () =>
        controller.abort()
      )
      try {
        const { previewImportBrowser } = await import('../../browser/import/browser-import-preview')
        return await previewImportBrowser(
          family,
          directory,
          sender,
          mode === 'extensionNames' ? mode : 'preview',
          controller.signal
        )
      } catch (error) {
        if (controller.signal.aborted) {
          return {}
        }
        throw error
      } finally {
        if (!controller.signal.aborted) {
          release()
        }
      }
    }
  )

  ipc.handle('browser:session:canOfferPasswordFile', async ({ sender }, profileId: unknown) => {
    if (
      !isTrustedBrowserRenderer(sender) ||
      typeof profileId !== 'string' ||
      !browserSessionRegistry.getProfile(profileId)
    ) {
      return false
    }
    // Check device support here. Choosing a file checks the destination vault and policy again.
    const { isTeamBrowserPasswordImportBlocked } = await import('../../browser/browser-team-policy')
    const { browserPasswordProtectionFailure } =
      await import('../../browser-passwords/browser-password-vault-file')
    return !isTeamBrowserPasswordImportBlocked() && !browserPasswordProtectionFailure()
  })
  ipc.handle(
    'browser:session:chooseImportFile',
    async ({ sender }, profileId: unknown, kinds: unknown): Promise<BrowserImportFileChoice> => {
      if (
        !isTrustedBrowserRenderer(sender) ||
        typeof profileId !== 'string' ||
        !browserSessionRegistry.getProfile(profileId) ||
        !Array.isArray(kinds)
      ) {
        return { status: 'unavailable' }
      }
      const choice = beginImportChoice(sender)
      try {
        const { fileKindAvailable, selectImportFile } =
          await import('../../browser/import/browser-import-file')
        if (choice.signal.aborted || sender.isDestroyed()) {
          return { status: 'canceled' }
        }
        const allowed = (['passwords', 'cookies'] as const).filter(
          (kind) => kinds.includes(kind) && fileKindAvailable(kind, profileId)
        )
        const availability =
          kinds.includes('passwords') && !allowed.includes('passwords')
            ? { passwordsUnavailable: true }
            : {}
        if (!allowed.length) {
          return { status: 'unavailable', ...availability }
        }
        const extensions = allowed.map((kind) => (kind === 'passwords' ? 'csv' : 'json'))
        const options: OpenDialogOptions = {
          properties: ['openFile', 'dontAddToRecent'],
          filters: [{ name: extensions.join(', ').toUpperCase(), extensions }]
        }
        const parent = BrowserWindow.fromWebContents(sender)
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        if (
          choice.signal.aborted ||
          result.canceled ||
          !result.filePaths[0] ||
          sender.isDestroyed() ||
          !isTrustedBrowserRenderer(sender)
        ) {
          return { status: 'canceled', ...availability }
        }
        const selected = await selectImportFile(
          sender,
          profileId,
          result.filePaths[0],
          allowed,
          choice.signal
        )
        return { ...selected, ...availability }
      } catch {
        return { status: choice.signal.aborted ? 'canceled' : 'unreadable' }
      } finally {
        choice.finish()
      }
    }
  )

  ipc.handle('browser:session:releaseImportSource', ({ sender }, id: unknown) => {
    if (isTrustedBrowserRenderer(sender) && typeof id === 'string') {
      releaseImportSelection(sender, id)
    }
  })
}

export function registerBrowserDataImportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('browser:session:chooseImportFolder')
    ipcMain.removeHandler('browser:session:previewImportFolder')
    ipcMain.removeHandler('browser:session:previewImportBrowser')
    ipcMain.removeHandler('browser:session:canOfferPasswordFile')
    ipcMain.removeHandler('browser:session:chooseImportFile')
    ipcMain.removeHandler('browser:session:releaseImportSource')
    ipcMain.removeHandler('browser:session:stopImport')
    ipcMain.removeHandler('browser:session:importDataFromBrowser')
  }

  registerImportSourceHandlers(ipc)

  ipc.handle('browser:session:stopImport', ({ sender }, runId: unknown) => {
    if (isTrustedBrowserRenderer(sender) && typeof runId === 'string') {
      running.get(sender)?.get(runId)?.abort()
      releaseImportSelection(sender, `run:${runId}`)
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

      const { runId, extensionIds, sourceStep } = args
      const tasks = running.get(event.sender) ?? new Map<string, AbortController>()
      const stepError = importStepError(args, tasks)
      if (stepError) {
        return { ok: false, reason: stepError }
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
      let run: InstalledImportRun | undefined
      const fileStep = args.browserFamily === 'file' && Boolean(runId)
      let keepRun = fileStep
      try {
        const { importBrowserDataFromBrowser } =
          await import('../../browser/import/import-browser-data')
        if (sourceStep || fileStep) {
          const { installedImportRun, expiredImportSource } =
            await import('../../browser/import/browser-import-run')
          if (controller.signal.aborted) {
            return { ok: false, reason: 'Import was canceled.' }
          }
          run = installedImportRun(event.sender, args)
          if (sourceStep && !run) {
            return expiredImportSource()
          }
        }
        const result = await importBrowserDataFromBrowser(
          {
            profileId: args.profileId,
            browserFamily: args.browserFamily,
            browserProfile: args.browserProfile,
            sshTargetId: args.sshTargetId,
            categories,
            runId,
            sourceStep,
            extensionIds,
            ...(sites.sites ? { sites: sites.sites } : {})
          },
          {
            renderer: event.sender,
            isRegisteredSshTarget,
            run,
            signal: controller.signal
          }
        )
        keepRun = fileStep || (result.ok && sourceStep !== 'last')
        return result
      } finally {
        if (keepRun && !controller.signal.aborted) {
          run?.waitForNextStep()
        } else {
          await run?.close()
        }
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
