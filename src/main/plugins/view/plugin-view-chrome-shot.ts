import { randomUUID } from 'node:crypto'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { PluginChromeShotResult } from '#shared/plugins/view/plugin-view-replies'
import type { WebContents } from 'electron'
import type {
  PluginChromeRegion,
  PluginViewColorScheme
} from '../../../shared/plugins/view/plugin-view-protocol'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'
import { capturePluginPanelPng, withPaintingWhileHidden } from './plugin-view-capture'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'
import { pluginShotThemeDecision } from './plugin-shot-policy'
import { resolvePluginViewLive } from './plugin-view-target'
import type { PluginViewDesktopDeps } from './plugin-view-desktop'

const CHROME_TIMEOUT_MS = 10_000
const MAX_ERRORS = 20

/** `shot --status-bar` / `--window`: captures Orca's own chrome, hidden window included, where
 *  plugins draw outside their panels (status bar items, for one). */
export async function shootPluginChrome(
  deps: PluginViewDesktopDeps,
  contents: WebContents,
  params: { pluginKey: string; region: PluginChromeRegion; colorScheme?: PluginViewColorScheme }
): Promise<PluginChromeShotResult> {
  const { pluginKey, region } = params
  await resolvePluginViewLive(deps.source, pluginKey)
  const { colorScheme, themeReason } = pluginShotThemeDecision(
    params.colorScheme,
    deps.windowShown()
  )
  const { cursor } = await deps.logsSince(pluginKey)
  const captureId = randomUUID()
  return withPaintingWhileHidden([contents], async () => {
    try {
      const reply = await requestPluginViewFromRenderer(
        contents,
        {
          kind: 'capture-chrome',
          region,
          ...(colorScheme === undefined ? {} : { colorScheme }),
          captureId
        },
        CHROME_TIMEOUT_MS
      )
      if (!reply.ok) {
        throw new PluginCliError('invalid_argument', reply.message, {
          reason: reply.code,
          nextSteps: [
            'Show the status bar from the View menu, or leave Settings, then run this again.'
          ]
        })
      }
      if (!reply.panel) {
        throw new Error(`Orca did not report where its ${region} is drawn.`)
      }
      deps.assertActive?.()
      const image = await capturePluginPanelPng(contents, reply.panel.rect)
      const logged = (await deps.logsSince(pluginKey, cursor)).lines
        .filter((line) => line.level === 'error')
        .map((line) => line.line)
      return {
        pluginKey,
        region,
        png: image.png.toString('base64'),
        width: image.width,
        height: image.height,
        colorScheme: reply.panel.colorScheme,
        themeApplied: reply.panel.themeApplied,
        ...(themeReason
          ? ({ themeReason } satisfies AddedReplyField<PluginChromeShotResult, 'themeReason'>)
          : {}),
        errors: logged.slice(0, MAX_ERRORS)
      }
    } finally {
      // Puts back the theme.
      await requestPluginViewFromRenderer(
        contents,
        { kind: 'end-capture', captureId },
        CHROME_TIMEOUT_MS
      ).catch(() => null)
    }
  })
}
