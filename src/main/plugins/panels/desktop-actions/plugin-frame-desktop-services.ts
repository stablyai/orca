import { app, BrowserWindow, dialog, shell, webContents } from 'electron'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { grantedHosts, rememberHost } from './plugin-external-host-grants'
import type { PanelMessageBudget } from '../../../../shared/plugins/frames/plugin-panel-message-budget'
import type { PluginDesktopFrameServices } from '../../workers/host-api/plugin-host-method-bindings'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../../workers/host-api/plugin-host-call-scope'
import type { Store } from '../../../persistence/loading-store/store'
import { translateMain } from '../../../i18n/main-i18n'
import { fullAppWindows, isFullTrustWindowSender } from '../../../window/app-window-registry'
import { memoizeSuccessfulLoad } from '../../../../shared/concurrency/memoize-successful-load'
import {
  PLUGIN_OPEN_HTTP_LINK_CHANNEL,
  PLUGIN_VIEW_NO_CHAT_INPUT_CODE,
  type PluginOpenHttpLinkRequest
} from '../../../../shared/plugins/view/plugin-view-protocol'

/** Backstop behind the frame host's one-call-per-gesture check: a few dialogs or tabs at most. */
const DESKTOP_FRAME_RATE_LIMIT = {
  maxMessages: 3,
  perMs: 10_000,
  maxBytes: Number.MAX_SAFE_INTEGER
}
/** The same backstop for clicks that open nothing. */
const CHAT_INPUT_RATE_LIMIT = { ...DESKTOP_FRAME_RATE_LIMIT, maxMessages: 20 }
const CHAT_INPUT_TIMEOUT_MS = 5_000
/** Why shorter: an insert at the last moment still has to be answered before the timeout. */
const CHAT_INPUT_ANSWER_MS = 4_000

// Every main window that hosts plugin frames; a call is honoured only from one of them.
const hostWindows = new Set<BrowserWindow>()
const trackedWindows = new WeakSet<BrowserWindow>()
const budgets = new Map<string, PanelMessageBudget>()
let services: PluginDesktopFrameServices | null = null
const getAskOnce = memoizeSuccessfulLoad(() =>
  import('../../consent/plugin-confirmation-gate').then(({ createPluginConfirmationGate }) =>
    createPluginConfirmationGate()
  )
)

/** Null in headless serve and before a main window exists: the methods then fail. */
export function getPluginDesktopFrameServices(): PluginDesktopFrameServices | null {
  return services
}

/** The host window whose frame made the call; accepts registered full windows too. */
function callingWindow(scope: PluginHostCallScope): BrowserWindow {
  const sender =
    scope.callerWebContentsId === undefined
      ? undefined
      : webContents.fromId(scope.callerWebContentsId)
  const window = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null
  const trusted =
    window !== null &&
    !window.isDestroyed() &&
    (hostWindows.has(window) || (sender !== undefined && isFullTrustWindowSender(sender)))
  if (!trusted) {
    throw new PluginHostCallError('unavailable', 'the window that made this call is gone')
  }
  return window
}

/** Where a host confirmation shows: the calling frame's window; for workers, Orca's focused
 *  full window, else the first one the person can see. */
export function confirmationWindow(
  scope: PluginHostCallScope,
  canConfirmInWindow: (window: BrowserWindow | null) => window is BrowserWindow
): BrowserWindow | null {
  if (scope.callerWebContentsId !== undefined) {
    return callingWindow(scope)
  }
  const unique = new Set<BrowserWindow>(hostWindows)
  for (const entry of fullAppWindows()) {
    unique.add(entry.window)
  }
  const windows = [...unique].filter((window) => !window.isDestroyed())
  return windows.find((window) => window.isFocused()) ?? windows.find(canConfirmInWindow) ?? null
}

async function admit(
  window: BrowserWindow,
  pluginId: string,
  limit = DESKTOP_FRAME_RATE_LIMIT
): Promise<void> {
  const key = `${window.id}\0${pluginId}${limit === DESKTOP_FRAME_RATE_LIMIT ? '' : '\0chat'}`
  let budget = budgets.get(key)
  if (!budget) {
    const { createPanelMessageBudget } =
      await import('../../../../shared/plugins/frames/plugin-panel-message-budget')
    budget = createPanelMessageBudget(limit)
    budgets.set(key, budget)
  }
  const now = Date.now()
  if (budget.admit(now, 0)) {
    throw new PluginHostCallError(
      'rate_limited',
      'too many requests; try again shortly',
      budget.retryAfterMs?.(now)
    )
  }
}

export function installPluginDesktopFrameServices(
  window: BrowserWindow,
  store:
    | Pick<Store, 'getSettings' | 'updateSettings'>
    | {
        granted: boolean
        remember: () => void
      }
): PluginDesktopFrameServices {
  if ('getSettings' in store) {
    hostWindows.add(window)
  }
  if (!trackedWindows.has(window)) {
    trackedWindows.add(window)
    window.once('closed', () => {
      hostWindows.delete(window)
      for (const key of budgets.keys()) {
        if (key.startsWith(`${window.id}\0`)) {
          budgets.delete(key)
        }
      }
    })
  }
  if ('getSettings' in store && services) {
    return services
  }
  const backend = 'getSettings' in store ? null : store
  const installed: PluginDesktopFrameServices = {
    async confirm(pluginId, subject, scope) {
      const [{ canConfirmInWindow, confirmPluginAction }, { pluginConfirmationCopy }, askOnce] =
        await Promise.all([
          import('../../consent/plugin-action-confirmation'),
          import('../../consent/plugin-confirmation-copy'),
          getAskOnce()
        ])
      if (backend) {
        scope.assertActive()
      }
      const window = confirmationWindow(scope, canConfirmInWindow)
      if (!canConfirmInWindow(window)) {
        return 'unavailable'
      }
      return askOnce(pluginId, async () => {
        await admit(window, pluginId)
        if (backend) {
          scope.assertActive()
        }
        // A worker that exits or cancels the call closes its question, freeing the plugin's turn.
        const { answer } = await confirmPluginAction(
          window,
          pluginConfirmationCopy(scope.pluginName ?? pluginId, subject),
          scope.signal
        )
        // The question may have stayed open while the plugin was disabled or removed.
        scope.assertActive()
        return answer
      })
    },
    async openExternal(pluginId, url, scope) {
      const [{ isPluginExternalUrl }, { confirmPluginExternalOpen }, { createPanelMessageBudget }] =
        await Promise.all([
          import('../../../../shared/plugins/workers/plugin-host-api'),
          import('./plugin-external-open-consent'),
          import('../../../../shared/plugins/frames/plugin-panel-message-budget')
        ])
      // Re-checked here: the shared schema already refused other schemes, but this is the sink.
      if (!isPluginExternalUrl(url)) {
        throw new Error('url must be an http:, https: or mailto: URL')
      }
      if (backend) {
        scope.assertActive()
      }
      const window = callingWindow(scope)
      const pluginName = scope.pluginName ?? pluginId
      const consent = await confirmPluginExternalOpen({
        window,
        granted: (host) =>
          'getSettings' in store ? grantedHosts(store, pluginId).includes(host) : store.granted,
        remember: (host) =>
          'getSettings' in store ? rememberHost(store, pluginId, host) : store.remember(),
        signal: backend ? scope.signal : undefined,
        pluginName,
        url,
        log: scope.log,
        admit: () => {
          const key = `${window.id}\0${pluginId}`
          let budget = budgets.get(key)
          if (!budget) {
            budget = createPanelMessageBudget(DESKTOP_FRAME_RATE_LIMIT)
            budgets.set(key, budget)
          }
          const now = Date.now()
          if (budget.admit(now, 0)) {
            throw new PluginHostCallError(
              'rate_limited',
              'too many requests; try again shortly',
              budget.retryAfterMs?.(now)
            )
          }
        }
      })
      if (consent !== 'allowed') {
        return {
          opened: false,
          reason: consent === 'cancelled' ? 'cancelled' : 'consent-unavailable'
        }
      }
      // The prompt may have stayed open while the plugin was disabled or removed.
      scope.assertActive()
      // Why: only a click on Orca's Link or Markdown link control follows the link setting; a
      // frame's own call (often sign-in) keeps the system browser, with its accounts.
      const { click } = scope
      const parsed = new URL(url)
      if (
        click !== undefined &&
        /^https?:$/.test(parsed.protocol) &&
        !window.isDestroyed() &&
        !window.webContents.isDestroyed()
      ) {
        // Parsed: the renderer takes only canonical http(s)://, which ' https:host' is not.
        const request: PluginOpenHttpLinkRequest = { url: parsed.href, click }
        window.webContents.send(PLUGIN_OPEN_HTTP_LINK_CHANNEL, request)
        return { opened: true }
      }
      await shell.openExternal(url)
      return { opened: true }
    },
    async saveFile(pluginId, input, scope) {
      const [
        { normalizeBrowserDownloadFilename },
        { blockedPluginSaveAsExtension },
        { markPluginSavedFileAsDownloaded }
      ] = await Promise.all([
        import('../../../../shared/browser/downloads/browser-download-filename'),
        import('../../../../shared/plugins/frames/plugin-save-as-extensions'),
        import('./plugin-save-as-download-mark')
      ])
      const refuseBlocked = (name: string): void => {
        const blocked = blockedPluginSaveAsExtension(name)
        if (blocked) {
          throw new Error(`plugins cannot save .${blocked} files: they would run when opened`)
        }
      }
      const parent = callingWindow(scope)
      await admit(parent, pluginId)
      if (backend) {
        scope.assertActive()
      }
      refuseBlocked(input.suggestedName ?? '')
      const name = normalizeBrowserDownloadFilename(
        input.suggestedName ?? 'download',
        process.platform
      )
      const options: Electron.SaveDialogOptions = {
        title: translateMain('plugins.frameSaveAs.title', 'Save File'),
        defaultPath: join(app.getPath('downloads'), name),
        filters: saveDialogFilters(name)
      }
      const result = await dialog.showSaveDialog(parent, options)
      if (result.canceled || !result.filePath) {
        return false
      }
      // Re-checked: the person may type a name, but plugin data still never becomes a program.
      refuseBlocked(result.filePath)
      // The dialog may have stayed open while the plugin was disabled or removed.
      scope.assertActive()
      const { data } = input
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
      if (backend) {
        const { replaceLocalFileBytesIfUnchanged } =
          await import('../../../filesystem/local-file-io/local-disk-bytes-replace')
        scope.assertActive()
        const written = await replaceLocalFileBytesIfUnchanged(
          result.filePath,
          async (temp, options) => {
            scope.assertActive()
            await writeFile(temp, bytes, options)
            scope.assertActive()
            await markPluginSavedFileAsDownloaded(temp)
          },
          {},
          scope.assertActive
        )
        if (!written.ok) {
          throw new Error('The destination changed while saving the file')
        }
      } else {
        await writeFile(result.filePath, bytes)
        await markPluginSavedFileAsDownloaded(result.filePath)
      }
      return true
    },
    async insertChatInput(pluginId, input, scope) {
      const { requestPluginViewFromRenderer } =
        await import('../../view/plugin-view-renderer-relay')
      const window = callingWindow(scope)
      await admit(window, pluginId, CHAT_INPUT_RATE_LIMIT)
      scope.assertActive()
      const reply = await requestPluginViewFromRenderer(
        window.webContents,
        { kind: 'insert-chat-input', answerBy: Date.now() + CHAT_INPUT_ANSWER_MS, ...input },
        CHAT_INPUT_TIMEOUT_MS
      )
      if (!reply.ok) {
        throw new PluginHostCallError(
          reply.code === PLUGIN_VIEW_NO_CHAT_INPUT_CODE ? 'unavailable' : 'action_failed',
          reply.message
        )
      }
      if (!reply.inserted) {
        throw new PluginHostCallError('action_failed', 'The chat did not confirm the insertion.')
      }
      return reply.inserted
    }
  }
  if (!backend) {
    services = installed
  }
  return installed
}

/** Any MIME type is accepted; the filter only follows the suggested name's extension. */
export function saveDialogFilters(name: string): Electron.FileFilter[] | undefined {
  const extension = extname(name).slice(1)
  if (!/^[\w.+-]{1,32}$/.test(extension)) {
    return undefined
  }
  return [
    { name: extension.toUpperCase(), extensions: [extension] },
    { name: translateMain('plugins.frameSaveAs.allFiles', 'All Files'), extensions: ['*'] }
  ]
}
