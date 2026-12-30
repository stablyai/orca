import type {
  CodexUsageRange,
  CodexUsageScope,
  CodexUsageSessionRow
} from '../../shared/agent-usage/analytics/codex-usage-types'
import type { CodexUsagePersistedState } from './types'
import { withoutFastLabel } from './codex-model-pricing'
import { getFilteredSessions, getScopedSessionModels } from './codex-usage-scope-filters'
import { buildScopedUsageSessionRow } from '../usage/rollups/scoped-recent-session-rows'

export function buildRecentSessions(
  state: CodexUsagePersistedState,
  scope: CodexUsageScope,
  range: CodexUsageRange,
  limit = 12
): CodexUsageSessionRow[] {
  return getFilteredSessions(state, scope, range)
    .slice(0, limit)
    .map((session) => {
      const row = buildScopedUsageSessionRow(session, scope)
      const models = new Set(
        getScopedSessionModels(session, scope).map((entry) => withoutFastLabel(entry.modelLabel))
      )
      return {
        ...row,
        // One model at both speeds is not a mix of models.
        model: models.size === 1 ? [...models][0] : row.model && withoutFastLabel(row.model),
        // Session-wide OR already covers every location's flag.
        hasInferredPricing: session.hasInferredPricing
      }
    })
}
