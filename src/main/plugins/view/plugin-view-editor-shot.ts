import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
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
  captureEditorGuestPng,
  capturePluginPanelPng,
  editorCaptureAfterInputError,
  requireVerifiedCapture,
  settlePluginFrameGuest,
  withPaintingWhileHidden
} from './plugin-view-capture'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'
import { focusEditorGuestForKeys } from './plugin-view-editor-key-focus'
import { PLUGIN_SHOT_ACT_WINDOW_SHOWN_MESSAGE, pluginShotThemeDecision } from './plugin-shot-policy'
import { resolvePluginViewEditor } from './plugin-view-target'
import type { PluginViewDesktopDeps } from './plugin-view-desktop'

export type PluginEditorShotResult = {
  pluginKey: string
  editorId: string
  title: string
  filePath: string
  /** Base64 PNG, one pixel per window point. */
  png: string
  width: number
  height: number
  colorScheme: PluginViewColorScheme
  themeApplied: boolean
  themeReason?: string
  /** The editor got its document before the capture. */
  settled: boolean
  /** It asked for its document within 5 s; false fails the CLI. */
  subscribed: boolean
  /** What it threw or logged as errors (content-policy blocks included) during the capture. */
  errors: string[]
  /** How many `acts` were sent. */
  acted?: number
  /** The acts ran on a temporary copy, so the file itself was never changed. */
  copy?: true
}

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
  onInput: (acted: number) => void
): Promise<void> {
  let lastPoint: { x: number; y: number } | null = null
  for (const [index, act] of acts.entries()) {
    if ('key' in act && guest) {
      // A canvas can keep focus to itself between acts, dropping later keys.
      await focusEditorGuestForKeys(guest.host, guest.contents, lastPoint)
    } else if (!('key' in act)) {
      const [x, y] = 'click' in act ? act.click : act.drag[1]
      lastPoint = { x, y }
    }
    for (const event of pluginEditorActInputEvents(act, target.origin, target.scale)) {
      target.contents.sendInputEvent(event)
      onInput(index + 1)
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
  const { cursor } = deps.logsSince(pluginKey)
  const captureId = randomUUID()
  return withPaintingWhileHidden([contents, ...deps.guestsOf(pluginKey)], async () => {
    // Why a copy: acts are real input, and a shot must never change the author's file.
    const scratchDir =
      acts && !params.inPlace
        ? await mkdtemp(join(deps.shotScratchRoot?.() ?? tmpdir(), 'orca-editor-shot-'))
        : null
    const shotPath = scratchDir ? join(scratchDir, basename(filePath)) : filePath
    let wokeGuest: WebContents | undefined
    let shot: PluginEditorShotResult
    let verdict: PluginViewReply | null = null
    let acted = 0
    try {
      if (scratchDir) {
        await copyFile(filePath, shotPath)
      }
      const reply: PluginViewReply = await requestPluginViewFromRenderer(
        contents,
        {
          kind: 'open-editor',
          pluginKey,
          editorId: editor.editorId,
          filePath: shotPath,
          ...(await pluginEditorFileTarget(shotPath)),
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
      if (drawn.guestUrl && !guest) {
        throw new PluginCliError('invalid_argument', 'The editor frame is no longer available.', {
          reason: 'capture_changed',
          nextSteps: ['Keep the editor open and in place, then retry.']
        })
      }
      if (guest?.getBackgroundThrottling()) {
        guest.setBackgroundThrottling(false)
        wokeGuest = guest
      }
      // A hidden host can still show the previous dock position when painting an iframe.
      if (!guest) {
        contents.invalidate()
      }
      await settlePluginFrameGuest(guest ?? contents)
      if (acts) {
        await runEditorActs(
          acts,
          guest
            ? { contents: guest, origin: { x: 0, y: 0 }, scale: 1 }
            : { contents, origin: drawn.rect, scale: contents.getZoomFactor() },
          guest && { host: contents, contents: guest },
          (count) => {
            acted = count
          }
        )
      }
      const image = guest
        ? await captureEditorGuestPng(guest, drawn.rect, contents.getZoomFactor())
        : await capturePluginPanelPng(contents, drawn.rect)
      // A slow scratch removal can time out independently of the surface verdict.
      if (scratchDir) {
        verdict = await requestPluginViewFromRenderer(
          contents,
          { kind: 'verify-editor-copy', captureId },
          OPEN_TIMEOUT_MS
        ).catch(() => null)
      }
      const logged = deps
        .logsSince(pluginKey, cursor)
        .lines.filter((line) => line.level === 'error')
        .map((line) => line.line)
      shot = {
        pluginKey,
        editorId: editor.editorId,
        title: editor.title,
        filePath,
        png: image.png.toString('base64'),
        width: image.width,
        height: image.height,
        colorScheme: drawn.colorScheme,
        themeApplied: drawn.themeApplied,
        ...(themeReason ? { themeReason } : {}),
        settled: drawn.settled,
        subscribed: drawn.subscribed === true,
        errors: [...(drawn.issue ? [drawn.issue] : []), ...logged].slice(0, MAX_ERRORS),
        ...(acts ? { acted: acts.length } : {}),
        ...(scratchDir ? { copy: true as const } : {})
      }
    } catch (error) {
      if (params.inPlace && acted > 0) {
        throw editorCaptureAfterInputError(acted)
      }
      throw error
    } finally {
      if (wokeGuest && !wokeGuest.isDestroyed()) {
        wokeGuest.setBackgroundThrottling(true)
      }
      // Puts back the theme and the editor's size, and closes what the shot opened.
      const ended = await requestPluginViewFromRenderer(
        contents,
        { kind: 'end-capture', captureId },
        OPEN_TIMEOUT_MS
      ).catch(() => null)
      if (scratchDir) {
        await rm(scratchDir, { recursive: true, force: true })
      } else {
        verdict = ended
      }
    }
    requireVerifiedCapture(verdict, 'editor', { inPlaceActions: params.inPlace ? acted : 0 })
    return shot
  })
}
