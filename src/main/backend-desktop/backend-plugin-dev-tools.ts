import { z } from 'zod'
import { PluginCliError } from '#shared/plugins/approval/plugin-cli-approval'
import type {
  PluginDesktopRequest,
  PluginDesktopState,
  PluginDevAction
} from '../plugins/plugin-desktop-snapshot'
import {
  loadPluginViewDesktop,
  pluginWindowContents
} from '../plugins/view/plugin-view-desktop-binding'
import { isPluginShotWindowShown } from '../plugins/view/plugin-shot-policy'
import { shootPluginReplay } from '../plugins/view/plugin-view-replay-shot'
import { mainWindow } from '../window/app-window-registry'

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
      (action.method !== 'shotReplay' &&
        (!state.chords.isRunnable(pluginKey) || state.findApprovedPlugin(pluginKey) !== plugin))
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
    if (!plugin || revision === undefined) {
      throw new Error('Plugin unavailable')
    }
    const view = await loadPluginViewDesktop(() => window, {
      assertActive,
      bindGuest(guest, url) {
        if (!url) {
          return
        }
        if (!guest || guest.isDestroyed()) {
          throw new Error('Plugin guest unavailable')
        }
        const page = guest.mainFrame
        guestCurrent = () =>
          !guest.isDestroyed() &&
          guest.hostWebContents === window?.webContents &&
          guest.mainFrame === page &&
          guest.getURL() === url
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
