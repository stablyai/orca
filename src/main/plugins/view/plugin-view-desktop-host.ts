import type { WebContents } from 'electron'
import { z } from 'zod'
import { PluginCliError } from '#shared/plugins/approval/plugin-cli-approval'
import type {
  PluginDesktopRequest,
  PluginDesktopState,
  PluginDevAction
} from '../plugin-desktop-snapshot'
import { livePluginFrameGuests } from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { loadPluginViewDesktop, pluginWindowContents } from './plugin-view-desktop-binding'
import { isPluginShotWindowShown } from './plugin-shot-policy'
import { shootPluginReplay } from './plugin-view-replay-shot'
import { mainWindow } from '../../window/app-window-registry'

export async function runPluginDevTool(
  action: PluginDevAction,
  state: PluginDesktopState,
  send: (req: PluginDesktopRequest, signal?: AbortSignal) => Promise<unknown>,
  signal: AbortSignal | undefined
) {
  const { pluginKey } = action.params
  const plugin = state.findApprovedPlugin(pluginKey)
  const revision = state.revision(pluginKey)
  const window = mainWindow()
  const frame = window?.webContents.mainFrame
  let guestCurrent: (() => boolean) | undefined
  function assertActive(checkGuest = true) {
    signal?.throwIfAborted()
    if (
      !state.available() ||
      (checkGuest && guestCurrent?.() === false) ||
      mainWindow() !== window ||
      window?.isDestroyed() ||
      window?.webContents.mainFrame !== frame ||
      (action.method !== 'shotReplay' && state.findApprovedPlugin(pluginKey) !== plugin)
    ) {
      throw new Error('Plugin unavailable')
    }
  }
  async function run() {
    assertActive()
    if (action.method === 'shotReplay') {
      if (!window) {
        throw new Error('Orca has no open window to show the plugin in; open one, then try again.')
      }
      return shootPluginReplay(
        { contents: window.webContents, windowShown: isPluginShotWindowShown(window) },
        action.params
      )
    }
    if (!plugin || revision === undefined || !state.chords.isRunnable(pluginKey)) {
      throw new Error('Plugin unavailable')
    }
    const view = await loadPluginViewDesktop(() => window, {
      assertActive,
      bindGuest(guest, url) {
        if (!url) {
          return
        }
        // A panel can change its URL and use the window capture. Editors still require their guest.
        const candidates = guest
          ? [guest]
          : action.method === 'shot'
            ? livePluginFrameGuests(pluginKey)
            : []
        const matches = (each: WebContents) =>
          !each.isDestroyed() &&
          each.hostWebContents === window?.webContents &&
          url.startsWith(`${each.mainFrame.origin}/`)
        const pages = candidates
          .filter(matches)
          .map((contents) => ({ contents, page: contents.mainFrame }))
        if (pages.length === 0) {
          throw new Error('Plugin guest unavailable')
        }
        guestCurrent = () =>
          pages.every(({ contents, page }) => matches(contents) && contents.mainFrame === page)
        assertActive()
      },
      source: { approved: plugin, revision },
      editorContents: async (filePath, alias) => {
        assertActive()
        const key = z
          .string()
          .parse(await send({ kind: 'editorOwner', pluginKey, filePath, alias }, signal))
        assertActive()
        return pluginWindowContents(key, true)
      },
      logsSince: async (key, cursor) => {
        assertActive()
        const logs = await send({ kind: 'logs', pluginKey: key, cursor }, signal)
        assertActive()
        return z
          .object({
            lines: z.array(z.object({ level: z.string(), line: z.string() })),
            cursor: z.string()
          })
          .parse(logs)
      }
    })
    assertActive()
    switch (action.method) {
      case 'open':
        return view.open(action.params)
      case 'shot':
        return view.shot(action.params)
      case 'shotChrome':
        return view.shotChrome(action.params)
      case 'shotEditor':
        return view.shotEditor(action.params)
    }
  }
  try {
    const result = await run()
    assertActive(false)
    return { result }
  } catch (error) {
    if (error instanceof PluginCliError) {
      const { code, message, data } = error
      return { failure: { code, message, data } }
    }
    throw error
  }
}
