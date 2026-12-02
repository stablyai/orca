import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { OrcadRollbackResult } from '../install/orcad-remote-rollback'

export function rollbackLiveChatRefusal(
  census: OrcadTerminalCensus
): Extract<OrcadRollbackResult, { outcome: 'refused' }> | null {
  if (census.chatSessions === null) {
    return {
      outcome: 'refused',
      code: 'orcad_rollback_census_unavailable',
      reason: 'Orca could not verify that the server has no running chats.'
    }
  }
  return (census.chatSessions ?? 0) > 0
    ? {
        outcome: 'refused',
        code: 'orcad_rollback_chats_running',
        reason: 'Close the chats running on this server before rolling it back.'
      }
    : null
}

export function rollbackRecountRefusal(
  census: OrcadTerminalCensus,
  requireOwnedFence: boolean
): OrcadRollbackResult | null {
  const chats = rollbackLiveChatRefusal(census)
  if (chats) {
    return chats
  }
  if (requireOwnedFence && (!census.admissionClosedUntil || census.chatSessions !== 0)) {
    return {
      outcome: 'refused',
      code: 'orcad_rollback_census_unavailable',
      reason:
        'Orca could not fence new launches and verify that the server has no running chats. Retry when the host answers.'
    }
  }
  const live = census.liveSessions
  if (live === 0) {
    return null
  }
  return {
    outcome: 'refused',
    code: live === null ? 'orcad_rollback_census_unavailable' : 'orcad_rollback_terminals_running',
    reason:
      live === null
        ? 'The server did not answer how many terminals it runs. Retry when it answers.'
        : 'A terminal opened on this server before it could be stopped; close it, then retry.'
  }
}

export const ROLLBACK_STALE_COUNT: OrcadRollbackResult = {
  outcome: 'refused',
  code: 'orcad_rollback_census_unavailable',
  reason: 'The terminal count went stale before the server could be stopped. Retry the rollback.'
}
