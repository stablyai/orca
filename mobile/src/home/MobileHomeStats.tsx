import { StyleSheet } from 'react-native'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { formatHomeAgentTime, type HomeStatsSummary } from '../stats/home-stats-total'
import { Text } from '../ui/components/Text'
import { cn, View } from '../ui/primitives'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

/** "Your stats": totals across every paired desktop that has answered, in one row of three. */
export function MobileHomeStats(props: { stats: HomeStatsSummary; first: boolean }) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const cells = [
    {
      key: 'agents',
      value: props.stats.totalAgentsSpawned.toLocaleString(locale),
      label: t('home.stats.agentsSpawned', 'Agents spawned')
    },
    {
      key: 'time',
      value: formatHomeAgentTime(props.stats.totalAgentTimeMs, t),
      label: t('home.stats.agentTime', 'Agent time')
    },
    {
      key: 'prs',
      value: props.stats.totalPRsCreated.toLocaleString(locale),
      label: t('home.stats.prsCreated', 'PRs created')
    }
  ]
  return (
    <>
      <MobileHomeSectionHeading title={t('home.stats.heading', 'Your stats')} first={props.first} />
      <View className="flex-row px-4">
        {cells.map((cell, index) => (
          <View
            key={cell.key}
            accessible
            accessibilityLabel={`${cell.label}, ${cell.value}`}
            className={cn(
              'min-w-0 flex-1 items-center gap-0.5 px-2 py-3',
              index > 0 && 'border-separator'
            )}
            style={index > 0 ? { borderLeftWidth: StyleSheet.hairlineWidth } : undefined}
          >
            <Text variant="title" numberOfLines={1} className="tabular-nums">
              {cell.value}
            </Text>
            <Text variant="footnote" tone="muted" numberOfLines={2} className="text-center">
              {cell.label}
            </Text>
          </View>
        ))}
      </View>
    </>
  )
}
