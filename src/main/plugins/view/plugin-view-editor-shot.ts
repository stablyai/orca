import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { PluginEditorShotResult } from '#shared/plugins/view/plugin-view-replies'
import type { WebContents } from 'electron'
import type {
  PluginViewColorScheme,
  PluginViewReply
} from '../../../shared/plugins/view/plugin-view-protocol'
import {
  pluginEditorActInputEvents,
  type PluginEditorShotAct
} from '../../../shared/plugins/view/plugin-editor-shot-acts'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'
import {
  capturePluginPanelPng,
  settlePluginFrameGuest,
  withPaintingWhileHidden
} from './plugin-view-capture'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'
import { focusEditorGuestForKeys } from './plugin-view-editor-key-focus'
import { PLUGIN_SHOT_ACT_WINDOW_SHOWN_MESSAGE, pluginShotThemeDecision } from './plugin-shot-policy'
import { resolvePluginViewEditor } from './plugin-view-target'
import type { PluginViewDesktopDeps } from './plugin-view-desktop'

/** What `plugins.open --editor` sends the renderer to find, or else open, the file's workspace. */
export async function pluginEditorFileTarget(
  filePath: string
): Promise<{ filePathAliases?: string[]; fallbackFolder: string }> {
  // Why the real path too: `/tmp` and `/private/tmp` are one folder on macOS.
  const real = await realpath(filePath).catch(() => null)
  return {
    ...(real && real !== filePath ? { filePathAliases: [real] } : {}),
    fallbackFolder: dirname(real ?? filePath)
  }
}

const RENDER_TIMEOUT_MS = 15_000
const REPLY_GRACE_MS = 10_000
const OPEN_TIMEOUT_MS = 10_000
const MAX_ERRORS = 20

/** Sends each act's input to the guest, or to the window's page at the frame's place, and lets
 *  the editor paint what it did before the next one. */
async function runEditorActs(
  acts: readonly PluginEditorShotAct[],
  target: { contents: WebContents; origin: { x: number; y: number }; scale: number },
  guest: { host: WebContents; contents: WebContents } | undefined,
  assertActive?: () => void
): Promise<void> {
  let lastPoint: { x: number; y: number } | null = null
  for (const act of acts) {
    assertActive?.()
    if ('key' in act && guest) {
      // A canvas can keep focus to itself between acts, dropping later keys.
      await focusEditorGuestForKeys(guest.host, guest.contents, lastPoint)
    } else if (!('key' in act)) {
      const [x, y] = 'click' in act ? act.click : act.drag[1]
      lastPoint = { x, y }
    }
    assertActive?.()
    for (const event of pluginEditorActInputEvents(act, target.origin, target.scale)) {
      target.contents.sendInputEvent(event)
    }
    await settlePluginFrameGuest(guest?.contents ?? target.contents)
  }
}

export async function shootPluginEditor(
  deps: PluginViewDesktopDeps,
  contents: WebContents,
  params: {
    pluginKey: string
    filePath: string
    colorScheme?: PluginViewColorScheme
    width?: number
    height?: number
    acts?: PluginEditorShotAct[]
    /** Act on the file itself instead of a copy. */
    inPlace?: boolean
  }
): Promise<PluginEditorShotResult> {
  const { pluginKey, filePath, acts } = params
  const editor = await resolvePluginViewEditor(deps.source, pluginKey, filePath)
  if (acts && deps.windowShown()) {
    throw new PluginCliError('invalid_argument', PLUGIN_SHOT_ACT_WINDOW_SHOWN_MESSAGE, {
      reason: 'window_shown',
      nextSteps: ['Minimize or hide Orca, then run this again.']
    })
  }
  const { colorScheme, themeReason } = pluginShotThemeDecision(
    params.colorScheme,
    deps.windowShown()
  )
  const { cursor } = await deps.logsSince(pluginKey)
  // Why a copy: acts are real input, and a shot must never change the author's file.
  const scratchDir =
    acts && !params.inPlace
      ? await mkdtemp(join(deps.shotScratchRoot?.() ?? tmpdir(), 'orca-editor-shot-'))
      : null
  const shotPath = scratchDir ? join(scratchDir, basename(filePath)) : filePath
  const captureId = randomUUID()
  return withPaintingWhileHidden([contents, ...deps.guestsOf(pluginKey)], async () => {
    let wokeGuest: WebContents | undefined
    try {
      if (scratchDir) {
        await copyFile(filePath, shotPath)
      }
      const target = await pluginEditorFileTarget(shotPath)
      deps.assertActive?.()
      const reply: PluginViewReply = await requestPluginViewFromRenderer(
        contents,
        {
          kind: 'open-editor',
          pluginKey,
          editorId: editor.editorId,
          filePath: shotPath,
          ...target,
          capture: {
            ...(scratchDir ? { scratch: true as const } : {}),
            ...(acts && params.inPlace ? { keepOpen: true as const } : {}),
            captureId,
            ...(colorScheme === undefined ? {} : { colorScheme }),
            ...(params.width === undefined ? {} : { width: params.width }),
            ...(params.height === undefined ? {} : { height: params.height }),
            timeoutMs: RENDER_TIMEOUT_MS
          }
        },
        RENDER_TIMEOUT_MS + REPLY_GRACE_MS
      )
      if (!reply.ok) {
        throw new PluginCliError('invalid_argument', reply.message, {
          reason: reply.code,
          nextSteps: [
            `\`orca plugin logs ${pluginKey}\` shows what the editor reported; fix it, then shoot again.`
          ]
        })
      }
      const drawn = reply.panel
      if (!drawn) {
        throw new Error('Orca did not report where the editor is drawn.')
      }
      // The guest isolates its own page, so its painting is kept awake here too.
      const guest = drawn.guestUrl
        ? deps
            .guestsOf(pluginKey)
            .find((each) =>
              drawn.guestContentsId === undefined
                ? each.getURL() === drawn.guestUrl
                : each.id === drawn.guestContentsId
            )
        : undefined
      deps.bindGuest?.(guest, drawn.guestUrl)
      if (guest?.getBackgroundThrottling()) {
        guest.setBackgroundThrottling(false)
        wokeGuest = guest
      }
      await settlePluginFrameGuest(guest)
      if (acts) {
        await runEditorActs(
          acts,
          guest
            ? { contents: guest, origin: { x: 0, y: 0 }, scale: 1 }
            : { contents, origin: drawn.rect, scale: contents.getZoomFactor() },
          guest && { host: contents, contents: guest },
          deps.assertActive
        )
      }
      deps.assertActive?.()
      const image = await capturePluginPanelPng(
        contents,
        drawn.rect,
        guest && drawn.guestRect
          ? { contents: guest, rect: drawn.guestRect, fromBitmap: deps.imageFromBitmap }
          : undefined
      )
      const logged = (await deps.logsSince(pluginKey, cursor)).lines
        .filter((line) => line.level === 'error')
        .map((line) => line.line)
      return {
        pluginKey,
        editorId: editor.editorId,
        title: editor.title,
        filePath,
        png: image.png.toString('base64'),
        width: image.width,
        height: image.height,
        colorScheme: drawn.colorScheme,
        themeApplied: drawn.themeApplied,
        ...(themeReason
          ? ({ themeReason } satisfies AddedReplyField<PluginEditorShotResult, 'themeReason'>)
          : {}),
        settled: drawn.settled,
        subscribed: drawn.subscribed === true,
        errors: [...(drawn.issue ? [drawn.issue] : []), ...logged].slice(0, MAX_ERRORS),
        ...(acts
          ? ({ acted: acts.length } satisfies AddedReplyField<PluginEditorShotResult, 'acted'>)
          : {}),
        ...(scratchDir
          ? ({ copy: true as const } satisfies AddedReplyField<PluginEditorShotResult, 'copy'>)
          : {})
      }
    } finally {
      if (wokeGuest && !wokeGuest.isDestroyed()) {
        wokeGuest.setBackgroundThrottling(true)
      }
      // Puts back the theme and the editor's size, and closes what the shot opened.
      await requestPluginViewFromRenderer(
        contents,
        { kind: 'end-capture', captureId },
        OPEN_TIMEOUT_MS
      ).catch(() => null)
      if (scratchDir) {
        await rm(scratchDir, { recursive: true, force: true })
      }
    }
  })
}
