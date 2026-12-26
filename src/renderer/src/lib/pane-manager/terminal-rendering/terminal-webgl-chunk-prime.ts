import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { ownWorkspaceValues } from '../../workspace/ownership/own-workspace-entries'
import { primeTerminalWebglAddon } from './terminal-webgl-addon-loader'

/** Wrap a terminal-hosting chunk's import so the WebGL addon loads alongside it; windows that never show a terminal never fetch it. */
export function withTerminalWebglPrime<T>(load: () => Promise<T>): () => Promise<T> {
  return () => {
    void primeTerminalWebglAddon()
    return load()
  }
}

/** Start the addon as soon as the session shows restored terminals so panes attach WebGL before first paint (#70469). */
export function primeTerminalWebglForRestoredSession(
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'>
): void {
  if (ownWorkspaceValues(session.tabsByWorktree ?? {}).some((tabs) => tabs.length > 0)) {
    void primeTerminalWebglAddon()
  }
}
