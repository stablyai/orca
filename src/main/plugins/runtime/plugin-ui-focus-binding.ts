import { app, BrowserWindow } from 'electron'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  readPluginFocusedSurface,
  type PluginFocusedSurface
} from '../../../shared/plugins/events/plugin-focused-surface'
import type { PluginEventName } from '../../../shared/plugins/manifest/plugin-manifest'
import { watchPluginUiFocus } from './plugin-runtime-binding'

/** Emits `ui.focus.changed` from session writes and window focus; returns the reader `ui.readFocus` answers from. */
export function bindPluginUiFocus(
  store: {
    getWorkspaceSession(hostId?: string | null): WorkspaceSessionState
    onWorkspaceSessionWritten(listener: () => void): () => void
  },
  isServeMode: boolean,
  events: {
    emitEvent(event: PluginEventName, payload: unknown): void
    wantsEvent(event: PluginEventName): boolean
  }
): () => PluginFocusedSurface {
  // Headless serve has no window to lose focus; its session follows the paired client's navigation.
  const readFocusedSurface = () =>
    readPluginFocusedSurface(
      readFocusSession(store),
      isServeMode || BrowserWindow.getFocusedWindow() !== null
    )
  return watchPluginUiFocus({
    events,
    readFocusedSurface,
    onFocusInputChanged: (listener) => {
      const stopSession = store.onWorkspaceSessionWritten(listener)
      app.on('browser-window-focus', listener)
      app.on('browser-window-blur', listener)
      return () => {
        stopSession()
        app.off('browser-window-focus', listener)
        app.off('browser-window-blur', listener)
      }
    }
  }).readFocusedSurface
}

/** Focus choices are global; tabs live in the active workspace's execution-host partition. */
function readFocusSession(store: {
  getWorkspaceSession(hostId?: string | null): WorkspaceSessionState
}): WorkspaceSessionState {
  const local = store.getWorkspaceSession()
  const hostId = local.activeWorkspaceExecutionHostId
  if (!hostId) {
    return local
  }
  const partition = store.getWorkspaceSession(hostId)
  if (partition === local) {
    return local
  }
  return {
    ...partition,
    activeWorkspaceKey: local.activeWorkspaceKey,
    activeWorktreeId: local.activeWorktreeId,
    activeGroupIdByWorktree: partition.activeGroupIdByWorktree ?? local.activeGroupIdByWorktree
  }
}
