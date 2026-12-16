import { flushSync } from 'react-dom'
import { parsePluginDeclarativeTree } from '../../../../../shared/plugins/declarative/plugin-declarative-tree'
import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { useAppStore } from '@/store'
import { usePluginShotReplayStore } from '@/store/plugins/capture/plugin-shot-replay'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { resolveRightSidebarSize } from '../../../../../shared/ui-chrome/sidebar-size'
import {
  selectRightSidebarActivityBarWidth,
  selectRightSidebarOccupiedWidth
} from '../../right-sidebar/layout/right-sidebar-width'
import { nextPaintedFrames, waitForColorScheme } from './plugin-view-panel-settle'

let replays = 0

const NOT_DRAWN = 'replay_not_drawn'

/** For the CLI's error output, like the other view replies; never shown in Orca's UI. */
function fail(requestId: string, code: string, message: string): PluginViewReply {
  return { requestId, ok: false, code, message }
}

export const PLUGIN_SHOT_REPLAY_SELECTOR = '[data-plugin-shot-replay]'

/** The preview's rect in CSS pixels, or null until it is laid out. */
export function measurePluginShotReplay(): {
  x: number
  y: number
  width: number
  height: number
} | null {
  const surface = document.querySelector(PLUGIN_SHOT_REPLAY_SELECTOR)
  if (!surface) {
    return null
  }
  const { x, y, width, height } = surface.getBoundingClientRect()
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

/** What the right sidebar draws its panel at now, so a replay matches the person's own width. */
function currentPanelWidth(): number {
  const state = useAppStore.getState()
  if (state.rightSidebarPosition === 'bottom') {
    const panel = document.querySelector(
      '[data-right-sidebar-open] [data-right-sidebar-panel-card]'
    )
    if (panel) {
      return panel.getBoundingClientRect().width
    }
    // The workspace spans the same grid column, including when the sidebar has never mounted.
    const workspace = document.querySelector('[data-workspace-shell-content]')
    if (workspace) {
      return Math.max(
        0,
        workspace.getBoundingClientRect().width - selectRightSidebarActivityBarWidth(state)
      )
    }
    return Math.max(0, window.innerWidth - selectRightSidebarOccupiedWidth(state))
  }
  return resolveRightSidebarSize({
    position: 'right',
    savedSize: state.rightSidebarWidth,
    viewportSize: window.innerWidth,
    occupiedWidth: selectRightSidebarOccupiedWidth(state)
  }).size
}

async function waitForSurface(timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs
  while (!measurePluginShotReplay()) {
    if (performance.now() >= deadline) {
      return false
    }
    // The surface is lazy, so its chunk may still be loading.
    await nextPaintedFrames()
  }
  return true
}

/**
 * Draws the tree in the detached preview and reports its rect. It never opens, switches or
 * touches a plugin panel; `end-capture` unmounts it.
 */
export async function replayPluginPanel(
  request: Extract<PluginViewRequest, { kind: 'replay-panel' }>
): Promise<PluginViewReply> {
  const { requestId, replay } = request
  const parsed = parsePluginDeclarativeTree(replay.tree)
  if (!parsed.ok) {
    return fail(requestId, 'invalid_tree', parsed.error)
  }
  const wantDark = replay.colorScheme === undefined ? null : replay.colorScheme === 'dark'
  const capture = usePluginViewCaptureStore.getState()
  const begin = (): void => capture.begin({ panelWidth: null, dark: wantDark })
  if (replay.width === undefined && capture.panelWidth !== null) {
    // Commit the saved dock before measuring the card temporarily moved by a live shot.
    flushSync(begin)
  } else {
    begin()
  }
  const width = Math.min(replay.width ?? currentPanelWidth(), window.innerWidth)
  replays += 1
  usePluginShotReplayStore.getState().show({ tree: parsed.tree, width, id: replays })
  if (!(await waitForSurface(replay.timeoutMs))) {
    return fail(requestId, NOT_DRAWN, 'Orca did not draw the scenario preview in time.')
  }
  await waitForColorScheme(wantDark)
  const rect = measurePluginShotReplay()
  if (!rect) {
    return fail(requestId, NOT_DRAWN, 'The preview has no area.')
  }
  const dark = document.documentElement.classList.contains('dark')
  return {
    requestId,
    ok: true,
    panel: {
      rect,
      ui: 'components',
      guestUrl: null,
      issue: null,
      colorScheme: dark ? 'dark' : 'light',
      themeApplied: wantDark !== null && dark === wantDark,
      settled: true
    }
  }
}

/** Unmounts the preview; part of `end-capture`. */
export function endPluginShotReplay(): void {
  usePluginShotReplayStore.getState().clear()
}
