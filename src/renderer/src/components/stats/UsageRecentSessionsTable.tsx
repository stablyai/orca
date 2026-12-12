import {
  formatCost,
  formatSessionTime,
  formatTokens,
  formatUsageProjectLabel
} from './usage-formatters'
import { useIntlLocale, useTranslate } from '../../i18n/use-translate'

type UsageRecentSession = {
  sessionId: string
  lastActiveAt: string
  projectLabel: string
  model: string | null
  inputTokens: number
  outputTokens: number
  estimatedCostUsd?: number | null
  totalTokens?: number
}

type UsageRecentSessionHeadings = readonly [
  lastActive: string,
  project: string,
  model: string,
  activity: string,
  input: string,
  output: string,
  trailing: string
]

type UsageRecentSessionsTableProps<Row extends UsageRecentSession> = {
  title: React.ReactNode
  description: React.ReactNode
  headings: UsageRecentSessionHeadings
  unknownModel: string
  rows: readonly Row[]
  getActivity: (row: Row) => number
  getCacheUsage: (row: Row) => {
    readTokens: number
    totalInputTokens: number
    writeTokens?: number
  }
  getModelSuffix?: (row: Row) => React.ReactNode
}

export function UsageRecentSessionsTable<Row extends UsageRecentSession>({
  title,
  description,
  headings,
  unknownModel,
  rows,
  getActivity,
  getCacheUsage,
  getModelSuffix
}: UsageRecentSessionsTableProps<Row>): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const percent = new Intl.NumberFormat(intlLocale, { style: 'percent' })
  const columns = [
    ...headings.slice(0, -1),
    t('auto.components.stats.UsageOverviewPane.3887b94ce5', 'Total tokens'),
    headings[6],
    t('usageSessions.cacheHitRate', 'Cache hit rate'),
    t('auto.components.stats.UsageOverviewPane.0eaf937335', 'Est. cost')
  ]
  return (
    <section className="rounded-lg border border-border/60 bg-card/40 p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
              {columns.map((heading) => (
                <th key={heading} scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-2 py-3 text-muted-foreground">
                  {t('auto.components.status.bar.tooltip.6d6df77f41', 'No data available')}
                </td>
              </tr>
            ) : null}
            {rows.map((row) => {
              const cache = getCacheUsage(row)
              const uncachedInputTokens = Math.max(
                0,
                cache.totalInputTokens - cache.readTokens - (cache.writeTokens ?? 0)
              )
              const hitRate =
                cache.totalInputTokens > 0
                  ? Math.min(cache.readTokens / cache.totalInputTokens, 1)
                  : null
              const totalTokens = row.totalTokens ?? cache.totalInputTokens + row.outputTokens
              return (
                <tr key={row.sessionId} className="border-b border-border/40 last:border-b-0">
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatSessionTime(row.lastActiveAt, intlLocale)}
                  </td>
                  <td className="px-2 py-2 text-foreground">
                    {formatUsageProjectLabel(row.projectLabel)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {row.model ?? unknownModel}
                    {getModelSuffix?.(row)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">{getActivity(row)}</td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatTokens(uncachedInputTokens, intlLocale)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatTokens(row.outputTokens, intlLocale)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatTokens(totalTokens, intlLocale)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatTokens(cache.readTokens, intlLocale)}
                    {cache.writeTokens === undefined ? null : (
                      <span className="block whitespace-nowrap text-xs">
                        {t('usageSessions.cacheWrite', '{{formatted}} written', {
                          formatted: formatTokens(cache.writeTokens, intlLocale)
                        })}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {hitRate === null ? '?' : percent.format(hitRate)}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {row.estimatedCostUsd == null ? '?' : formatCost(row.estimatedCostUsd)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
