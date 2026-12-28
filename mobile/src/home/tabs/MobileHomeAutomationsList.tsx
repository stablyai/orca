import { ListFilter, Plus } from 'lucide-react-native'
import { useLayoutEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { MobileAutomationRow } from '../../automations/automation-reply-schema'
import { automationNextRunWhen } from '../../automations/automation-next-run-label'
import { automationRunStatusLabel } from '../../automations/automation-run-presentation'
import { automationScheduleText } from '../../automations/automation-schedule-label'
import type { Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeAutomationRow } from './MobileHomeAutomationRows'
import {
  HOME_AUTOMATION_KINDS,
  type HomeAutomationGroup,
  type HomeAutomationKind,
  type HomeAutomationListItem
} from './home-automation-list'

/** One virtualized item: a group's heading, or a row inside its group's rounded card. */
export function HomeAutomationListItemView(props: {
  item: HomeAutomationListItem
  now: number
  doneOpen: boolean
  searching: boolean
  onToggleDone: () => void
  project: (automation: MobileAutomationRow['automation']) => string | undefined
  enabled: (row: MobileAutomationRow) => boolean
  disabled: boolean
  onToggle: (row: MobileAutomationRow, enabled: boolean) => void
  onOpen: (automationId: string) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const list = useThemedStyles(homeListStylesSheet)
  const { item } = props
  if (item.kind === 'heading') {
    const titles = {
      attention: t('home.automationsTab.needsAttention', 'Needs attention'),
      active: t('home.automationsTab.active', 'Active'),
      paused: t('home.automationsTab.paused', 'Paused'),
      done: t('home.automationsTab.done', 'Done')
    }
    // A search shows every match, so Done has nothing to fold then.
    const folds = item.group === 'done' && !props.searching
    return (
      <View style={styles.inset}>
        <MobileHomeSectionHeading
          title={titles[item.group]}
          count={item.count}
          aside={
            folds
              ? props.doneOpen
                ? t('home.automationsTab.hide', 'Hide')
                : t('home.automationsTab.show', 'Show')
              : undefined
          }
          onAsidePress={folds ? props.onToggleDone : undefined}
          // The first group keeps the same gap under the switch as between groups.
          first={false}
        />
      </View>
    )
  }
  return (
    <View
      style={[
        list.virtualGroupCell,
        item.first && list.virtualGroupFirst,
        item.last && list.virtualGroupLast
      ]}
    >
      {item.first ? null : <View style={[list.separator, list.fullSeparator]} />}
      <MobileHomeAutomationRow
        row={item.row}
        {...homeAutomationSubtitle(
          item.row,
          item.group,
          props.project(item.row.automation),
          props.now,
          t,
          intlLocale
        )}
        project={props.project(item.row.automation)}
        enabled={props.enabled(item.row)}
        disabled={props.disabled}
        onToggle={props.onToggle}
        onOpen={props.onOpen}
      />
    </View>
  )
}

// Needs attention says how the last run went; Active says when it runs next. Paused and Done keep
// the page's schedule line, and an automation whose owner is gone says that.
function homeAutomationSubtitle(
  row: MobileAutomationRow,
  group: HomeAutomationGroup,
  project: string | undefined,
  now: number,
  t: Translate,
  intlLocale: string
): { subtitle?: string; alert?: boolean; subtitleEnd?: string } {
  const { automation, item } = row
  if (item.selector.kind === 'orphan') {
    return {}
  }
  const status = item.usageSummary?.lastRunStatus
  const lastRunAt = item.usageSummary?.lastRunAt
  if (group === 'attention' && status) {
    const ago = lastRunAt ? formatTimeAgo(lastRunAt, now, t) : null
    return {
      subtitle: [automationRunStatusLabel(status, t), ago].filter(Boolean).join(' · '),
      alert: true
    }
  }
  if (group === 'active') {
    const once =
      automation.once === undefined ? null : automationScheduleText(automation, t, intlLocale)
    const next = automationNextRunWhen(automation, t, intlLocale, now)
    return { subtitle: [once, next].filter(Boolean).join(' · '), subtitleEnd: project }
  }
  return {}
}

/** A bar that goes away covers nothing, so the list and Home's dictation clearance drop its
 *  height. A layout cleanup runs before the bar that replaces it reports its own. */
export function useBarHeightResetOnLeave(onCoveredHeightChange: (height: number) => void) {
  useLayoutEffect(() => () => onCoveredHeightChange(0), [onCoveredHeightChange])
}

/** The tab's bar above the tabs, like Agents': filter, search, and + for a new automation. */
export function MobileHomeAutomationsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  kind: HomeAutomationKind
  onKindChange: (kind: HomeAutomationKind) => void
  onCoveredHeightChange: (height: number) => void
  /** Absent while the computer can't take a new one. */
  onCreate?: () => void
}) {
  const t = useMobileTranslation()
  useBarHeightResetOnLeave(props.onCoveredHeightChange)
  const [showFilters, setShowFilters] = useState(false)
  const count = props.kind === 'all' ? 0 : 1
  const kindLabels: Record<HomeAutomationKind, string> = {
    all: t('home.automationsTab.kindAll', 'All'),
    repeating: t('home.automationsTab.kindRepeating', 'Repeating'),
    once: t('home.automationsTab.kindOnce', 'One-time'),
    events: t('home.automationsTab.kindEvents', 'On events')
  }
  return (
    <>
      <BottomSearchBar
        value={props.query}
        onChangeText={props.onQueryChange}
        placeholder={t('automations.mobile.searchAutomations', 'Search automations')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        grouped
        leading={{
          icon: ListFilter,
          accessibilityLabel:
            count === 0
              ? t('agents.filterSheet.title', 'Filter')
              : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count }),
          onPress: () => setShowFilters(true),
          badge: count
        }}
        primary={
          props.onCreate
            ? {
                icon: Plus,
                accessibilityLabel: t('home.automationsTab.newAutomation', 'New automation'),
                onPress: props.onCreate
              }
            : undefined
        }
        onCoveredHeightChange={props.onCoveredHeightChange}
      />
      <BottomDrawer visible={showFilters} onClose={() => setShowFilters(false)}>
        <View style={styles.sheetHeader}>
          <SheetHeader
            title={t('agents.filterSheet.title', 'Filter')}
            leading={{
              label: t('agents.filterSheet.reset', 'Reset'),
              onPress: () => props.onKindChange('all'),
              disabled: count === 0
            }}
            trailing={{
              label: t('agents.filterSheet.done', 'Done'),
              onPress: () => setShowFilters(false)
            }}
          />
        </View>
        <SectionHeader title={t('agents.filterSheet.show', 'Show')} first />
        <ListGroup>
          {HOME_AUTOMATION_KINDS.map((kind) => (
            <ListRow
              key={kind}
              title={kindLabels[kind]}
              selected={props.kind === kind}
              accessibilityRole="radio"
              onPress={() => props.onKindChange(kind)}
            />
          ))}
        </ListGroup>
      </BottomDrawer>
    </>
  )
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: spacing.lg },
  sheetHeader: { marginBottom: spacing.xs }
})
