import { buildTokenUsageSummary } from '../usage/rollups/token-usage-projections'
export {
  buildTokenUsageBreakdownRows as buildMuseUsageBreakdownRows,
  buildTokenUsageDailyPoints as buildMuseUsageDailyPoints,
  buildTokenUsageRecentSessions as buildMuseUsageRecentSessions
} from '../usage/rollups/token-usage-projections'

export function buildMuseUsageSummary(...args: Parameters<typeof buildTokenUsageSummary>) {
  const summary = buildTokenUsageSummary(...args)
  return { ...summary, hasAnyMuseData: args[2].length > 0 || args[3].length > 0 }
}
