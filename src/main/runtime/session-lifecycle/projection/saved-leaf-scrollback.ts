import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** A pane's scrollback saved with the session; the local-only copy wins, as the ordinary park writes it last. */
export function savedLeafScrollback(
  session: WorkspaceSessionState | null | undefined,
  tabId: string,
  leafId: string
): { inline: string | null; ref: string | null } {
  const layout = session?.terminalLayoutsByTabId?.[tabId]
  const inline =
    session?.localOnlyScrollbackByTabId?.[tabId]?.[leafId] ||
    layout?.buffersByLeafId?.[leafId] ||
    null
  return { inline, ref: inline ? null : layout?.scrollbackRefsByLeafId?.[leafId] || null }
}
