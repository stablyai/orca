import { randomUUID } from 'node:crypto'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type {
  PluginChromeShotResult,
  PluginEditorShotResult,
  PluginShotNotShown,
  PluginShotReplayResult,
  PluginShotResult,
  PluginViewOpenResult
} from '#shared/plugins/view/plugin-view-replies'
import { BrowserWindow, type WebContents } from 'electron'
import type { z } from 'zod'
import type {
  PluginShotChromeParams,
  PluginShotEditorParams,
  PluginShotReplayParams
} from '../../../shared/rpc-contract/plugins/plugins-params'
import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewColorScheme,
  type PluginViewReply
} from '../../../shared/plugins/view/plugin-view-protocol'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'
import {
  capturePluginPanelPng,
  type BitmapImageFactory,
  settlePluginFrameGuest,
  withPaintingWhileHidden
} from './plugin-view-capture'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'
import { runPluginHtmlShotActs } from './plugin-html-shot-acts'
import { pluginShotActRefusal, pluginShotThemeDecision } from './plugin-shot-policy'
import { shootPluginReplay } from './plugin-view-replay-shot'
import type { PluginShotAct } from '../../../shared/plugins/view/plugin-shot-acts'
import { pluginEditorFileTarget, shootPluginEditor } from './plugin-view-editor-shot'
import { shootPluginChrome } from './plugin-view-chrome-shot'
import {
  resolvePluginViewEditor,
  resolvePluginViewPanel,
  type PluginViewSource
} from './plugin-view-target'

export type PluginViewDesktop = {
  open(params: {
    pluginKey: string
    panelId?: string
    filePath?: string
  }): Promise<PluginViewOpenResult>
  shot(params: {
    pluginKey: string
    panelId?: string
    colorScheme?: PluginViewColorScheme
    width?: number
    ifShown?: boolean
    acts?: PluginShotAct[]
  }): Promise<PluginShotResult | PluginShotNotShown>
  /** `shot --scenario`: captures a CLI-rendered tree without opening the plugin's panel. */
  shotReplay(params: z.infer<typeof PluginShotReplayParams>): Promise<PluginShotReplayResult>
  /** `shot --editor`: opens the file in the plugin's editor and captures that editor. */
  shotEditor(params: z.infer<typeof PluginShotEditorParams>): Promise<PluginEditorShotResult>
  /** `shot --status-bar` / `--window`: captures Orca's own chrome, where plugins draw too. */
  shotChrome(params: z.infer<typeof PluginShotChromeParams>): Promise<PluginChromeShotResult>
}

export type PluginViewDesktopDeps = {
  /** The main window's renderer, or null when Orca has no window open. */
  rendererContents(): WebContents | null
  editorContents(filePath: string, alias?: string): Promise<WebContents>
  /** The main window is on screen: visible and not minimized. */
  windowShown(): boolean
  source: PluginViewSource
  logsSince(
    pluginKey: string,
    cursor?: string
  ): { lines: readonly { level: string; line: string }[]; cursor: string }
  guestsOf(pluginKey: string): WebContents[]
  /** `nativeImage.createFromBitmap`, to draw an html panel's guest over the window capture. */
  imageFromBitmap: BitmapImageFactory
  /** Where `shot --editor --act` copies the file; the OS temp folder when absent. */
  shotScratchRoot?: () => string
}

const OPEN_TIMEOUT_MS = 10_000
// Why 15s: a cold components panel transpiles and boots its guest before the first tree.
const RENDER_TIMEOUT_MS = 15_000
const REPLY_GRACE_MS = 5_000
// Why: each act may wait up to 3s for the panel to settle, plus the frames that paint it.
const ACT_TIMEOUT_MS = 4_000
// Why: after drawing, a shot waits up to 3s more for the panel's worker to answer.
const SETTLE_TIMEOUT_MS = 3_500
const MAX_ERRORS = 20

function failed(reply: PluginViewReply): PluginCliError | null {
  return reply.ok
    ? null
    : new PluginCliError('invalid_argument', reply.message, {
        reason: reply.code,
        nextSteps:
          reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE
            ? ['Open a workspace in Orca, then run this again.']
            : []
      })
}

export function createPluginViewDesktop(deps: PluginViewDesktopDeps): PluginViewDesktop {
  const requireContents = (): WebContents => {
    const contents = deps.rendererContents()
    if (!contents || contents.isDestroyed()) {
      throw new Error('Orca has no open window to show the plugin in; open one, then try again.')
    }
    return contents
  }

  return {
    open: async ({ pluginKey, panelId, filePath }) => {
      if (filePath !== undefined) {
        const editor = await resolvePluginViewEditor(deps.source, pluginKey, filePath)
        const target = await pluginEditorFileTarget(filePath)
        const reply = await requestPluginViewFromRenderer(
          await deps.editorContents(filePath, target.filePathAliases?.[0]),
          {
            kind: 'open-editor',
            pluginKey,
            editorId: editor.editorId,
            filePath,
            ...target
          },
          OPEN_TIMEOUT_MS
        )
        const error = failed(reply)
        if (error) {
          throw error
        }
        return {
          pluginKey,
          kind: 'editor',
          editorId: editor.editorId,
          title: editor.title,
          filePath
        }
      }
      const panel = await resolvePluginViewPanel(deps.source, pluginKey, panelId)
      const reply = await requestPluginViewFromRenderer(
        requireContents(),
        { kind: 'open-panel', pluginKey, panelId: panel.panelId },
        OPEN_TIMEOUT_MS
      )
      const error = failed(reply)
      if (error) {
        throw error
      }
      return { pluginKey, kind: 'panel', panelId: panel.panelId, title: panel.title }
    },

    shotEditor: (params) => shootPluginEditor(deps, requireContents(), params),
    shotChrome: (params) => shootPluginChrome(deps, requireContents(), params),

    shotReplay: (params) =>
      shootPluginReplay({ contents: requireContents(), windowShown: deps.windowShown() }, params),

    shot: async ({ pluginKey, panelId, colorScheme: requested, width, ifShown, acts }) => {
      const panel = await resolvePluginViewPanel(deps.source, pluginKey, panelId)
      const contents = requireContents()
      const actRefusal = acts ? pluginShotActRefusal(panel.ui, deps.windowShown(), acts) : null
      if (actRefusal) {
        throw new PluginCliError('invalid_argument', actRefusal.message, {
          reason: actRefusal.reason,
          nextSteps: actRefusal.nextSteps
        })
      }
      const actsTimeoutMs = (acts?.length ?? 0) * ACT_TIMEOUT_MS
      const { colorScheme, themeReason } = pluginShotThemeDecision(requested, deps.windowShown())
      const { cursor } = deps.logsSince(pluginKey)
      const captureId = randomUUID()
      return withPaintingWhileHidden([contents, ...deps.guestsOf(pluginKey)], async () => {
        let restored: boolean | undefined
        const shot = await (async (): Promise<PluginShotResult | PluginShotNotShown> => {
          try {
            const reply = await requestPluginViewFromRenderer(
              contents,
              {
                kind: 'open-panel',
                pluginKey,
                panelId: panel.panelId,
                capture: {
                  guestRevision: panel.guestRevision,
                  ...(width === undefined ? {} : { width }),
                  ...(colorScheme === undefined ? {} : { colorScheme }),
                  ...(ifShown ? { ifShown: true } : {}),
                  ...(acts && panel.ui === 'components' ? { acts } : {}),
                  captureId,
                  timeoutMs: RENDER_TIMEOUT_MS
                }
              },
              RENDER_TIMEOUT_MS + SETTLE_TIMEOUT_MS + actsTimeoutMs + REPLY_GRACE_MS
            )
            if (ifShown && !reply.ok && reply.code === PLUGIN_VIEW_NOT_SHOWN_CODE) {
              return {
                pluginKey,
                panelId: panel.panelId,
                title: panel.title,
                notShown: reply.message
              }
            }
            const error = failed(reply)
            if (error) {
              throw error
            }
            const drawn = reply.ok ? reply.panel : undefined
            if (!drawn) {
              throw new Error('Orca did not report where the panel is drawn.')
            }
            const guests =
              drawn.ui === 'html'
                ? deps
                    .guestsOf(pluginKey)
                    .filter((each) => !each.isDestroyed() && each.getURL() === drawn.guestUrl)
                : []
            const guest = guests[0]
            await settlePluginFrameGuest(guest)
            // A capture can tolerate a missing guest. Never press in a guessed or stale one.
            const actions =
              acts && panel.ui === 'html'
                ? await runPluginHtmlShotActs(
                    drawn.settled && drawn.guestRect && guests.length === 1 ? guest : undefined,
                    drawn.guestUrl,
                    acts,
                    () => deps.windowShown(),
                    BrowserWindow.fromWebContents(contents)
                  )
                : drawn.actions
            const image = await capturePluginPanelPng(
              contents,
              drawn.rect,
              guest && drawn.guestRect
                ? { contents: guest, rect: drawn.guestRect, fromBitmap: deps.imageFromBitmap }
                : undefined
            )
            const logged = deps
              .logsSince(pluginKey, cursor)
              .lines.filter((line) => line.level === 'error')
              .map((line) => line.line)
            return {
              pluginKey,
              panelId: panel.panelId,
              title: panel.title,
              ui: drawn.ui,
              png: image.png.toString('base64'),
              width: image.width,
              height: image.height,
              colorScheme: drawn.colorScheme,
              themeApplied: drawn.themeApplied,
              ...(themeReason
                ? ({ themeReason } satisfies AddedReplyField<PluginShotResult, 'themeReason'>)
                : {}),
              settled: drawn.settled,
              errors: [...(drawn.issue ? [drawn.issue] : []), ...logged].slice(0, MAX_ERRORS),
              ...(drawn.pendingRequests === undefined
                ? {}
                : ({ pendingRequests: drawn.pendingRequests } satisfies AddedReplyField<
                    PluginShotResult,
                    'pendingRequests'
                  >)),
              ...(actions
                ? ({ actions } satisfies AddedReplyField<PluginShotResult, 'actions'>)
                : {})
            }
          } finally {
            const ended = await requestPluginViewFromRenderer(
              contents,
              { kind: 'end-capture', captureId },
              OPEN_TIMEOUT_MS
            ).catch(() => null)
            restored = ended?.ok ? ended.restored : undefined
          }
        })()
        // After --act: whether the panel's atoms were put back once the capture ended.
        return 'png' in shot && acts
          ? ({ ...shot, restored: restored === true } satisfies AddedReplyField<
              PluginShotResult,
              'restored'
            >)
          : shot
      })
    }
  }
}
