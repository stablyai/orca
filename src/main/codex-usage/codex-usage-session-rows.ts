import type {
  CodexUsageRange,
  CodexUsageScope,
  CodexUsageSessionRow
} from '../../shared/agent-usage/analytics/codex-usage-types'
import type { CodexUsagePersistedState } from './types'
import { getFilteredSessions } from './codex-usage-scope-filters'
import { buildScopedUsageSessionRow } from '../usage/rollups/scoped-recent-session-rows'

export function buildRecentSessions(
  state: CodexUsagePersistedState,
  scope: CodexUsageScope,
  range: CodexUsageRange,
  limit = 12
): CodexUsageSessionRow[] {
  return getFilteredSessions(state, scope, range)
    .slice(0, limit)
    .map((session) => ({
      ...buildScopedUsageSessionRow(session, scope),
      // Session-wide OR already covers every location's flag.
      hasInferredPricing: session.hasInferredPricing
    }))
}
