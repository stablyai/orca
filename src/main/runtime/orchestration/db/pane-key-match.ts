export { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

export function parseWorkerTerminalPriorOwnerIds(value: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')
      ? parsed
      : null
  } catch {
    return null
  }
}

// An indexable suffix prefilter narrows candidates; isEquivalentPaneKey still decides equivalence.
export const RUN_PANE_KEY_MATCH_SUFFIX_SQL =
  "substr(coordinator_pane_key, instr(coordinator_pane_key, ':') + 1)"
export const DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL =
  "substr(assignee_pane_key, instr(assignee_pane_key, ':') + 1)"
export const CREATOR_PANE_KEY_MATCH_SUFFIX_SQL =
  "substr(creator_pane_key, instr(creator_pane_key, ':') + 1)"
export const REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL =
  "substr(pane_key, instr(pane_key, ':') + 1)"
export const WORKER_TERMINAL_PANE_KEY_MATCH_SUFFIX_SQL = REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL

export function paneKeyMatchSuffix(paneKey: string): string {
  const colon = paneKey.indexOf(':')
  return colon === -1 ? paneKey : paneKey.slice(colon + 1)
}
