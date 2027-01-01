import { automationOrphanIssueText } from './automation-orphan-issue-copy'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { PickedRowContext } from '../layout/list-beside'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { CalendarClock } from 'lucide-react-native'
import { createContext, useContext, useMemo, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { MobileNoMatchState, MobileStateView } from '../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { BottomSearchBar, type BottomSearchBarProps } from '../components/nav-bar/BottomSearchBar'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileTuiAgentLabels } from '../agents/use-mobile-tui-agent-label'
import { BoldMatches } from '../bots/MobileBotPreviewMatches'
import { buildAutomationSearchIndex, searchAutomations } from './automation-list-search'
import { automationScheduleText } from './automation-schedule-label'
import { automationBotPausedLabel } from './automation-next-run-label'
import type { MobileAutomationRow } from './automation-reply-schema'

/** New automation, for the search bar of a list beside its page: up in that narrow bar it would cut the title. */
export const NewInSearchBarContext = createContext<BottomSearchBarProps['primary']>(undefined)

export function AutomationList(props: {
  /** Opened on one automation: no rows, just whether it's gone. */
  focused?: { missing: boolean }
  rows: MobileAutomationRow[]
  loaded: boolean
  search: AutomationListSearch
  disabled: boolean
  connected: boolean
  projectName: (automation: MobileAutomationRow['automation']) => string | undefined
  onCreate: () => void
  onOpen: (row: MobileAutomationRow) => void
  enabledOf: (row: MobileAutomationRow) => boolean
  onToggle: (row: MobileAutomationRow, enabled: boolean) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const picked = useContext(PickedRowContext)
  const { rows, projectName } = props
  const { query, setQuery } = props.search
  const agentLabel = useMobileTuiAgentLabels()
  const index = useMemo(
    () =>
      buildAutomationSearchIndex(rows, (row) => ({
        name: row.automation.name,
        subtitle: automationRowSubtitle(row, projectName(row.automation), t, intlLocale).subtitle,
        agent: agentLabel(row.automation.agentId),
        prompt: row.automation.prompt
      })),
    [rows, projectName, t, intlLocale, agentLabel]
  )
  const matches = useMemo(() => searchAutomations(index, query), [index, query])
  if (!props.loaded) {
    return (
      <MobileStateView
        loading
        title={t('automations.mobile.loadingAutomations', 'Loading automations…')}
      />
    )
  }
  if (props.focused) {
    return props.focused.missing ? (
      <MobileStateView
        icon={CalendarClock}
        title={t('automations.mobile.automationGone', 'This automation no longer exists')}
      />
    ) : null
  }
  if (props.rows.length === 0) {
    return (
      <MobileStateView
        icon={CalendarClock}
        title={automationsEmptyTitle(t)}
        message={automationsEmptyMessage(t)}
        action={
          props.disabled
            ? null
            : {
                label: t('automations.mobile.newAutomation', 'New automation'),
                onPress: props.onCreate
              }
        }
      />
    )
  }
  // Only a query empties a list that has rows.
  if (matches.length === 0) {
    return <MobileNoMatchState onClear={() => setQuery('')} />
  }
  return (
    <ListGroup>
      {matches.map((match) => {
        const { row, promptSnippet: snippet } = match
        const { automation } = row
        const orphan = row.item.selector.kind === 'orphan'
        const line = snippet?.text ?? match.fields.subtitle
        const lineRanges = snippet?.ranges ?? match.subtitleRanges
        return (
          <ListRow
            emphasis="content"
            key={automation.id}
            current={picked === automation.id}
            title={automation.name}
            titleContent={
              match.nameRanges.length > 0 ? (
                <BoldMatches text={automation.name} ranges={match.nameRanges} />
              ) : undefined
            }
            subtitle={line}
            subtitleContent={
              lineRanges.length > 0 ? <BoldMatches text={line} ranges={lineRanges} /> : undefined
            }
            subtitleLines={1}
            subtitleColor={orphan && !snippet ? colors.statusRed : undefined}
            subtitleIcon={
              orphan || snippet ? undefined : (
                <MobileAgentIcon agentId={automation.agentId} size={12} />
              )
            }
            accessibilityLabel={`${automation.name}, ${line}`}
            onPress={() => props.onOpen(row)}
            accessory={
              <MobileSwitch
                accessibilityLabel={t(
                  'automations.mobile.runOnSchedule',
                  'Run {{name}} on schedule',
                  { name: automation.name }
                )}
                value={props.enabledOf(row)}
                onValueChange={(enabled) => props.onToggle(row, enabled)}
                disabled={!props.connected}
              />
            }
          />
        )
      })}
    </ListGroup>
  )
}

/** The Automations tab's search: its query, and the height its bar covers while the bar shows. */
export function useAutomationListSearch(
  catalog: { loaded: boolean; rows: readonly unknown[] },
  tab: 'automations' | 'runs'
) {
  const [query, setQuery] = useState('')
  const [coveredHeight, setCoveredHeight] = useState(0)
  // Only once there are automations to search, as on Home's Bots tab.
  const shown = tab === 'automations' && catalog.loaded && catalog.rows.length > 0
  return { query, setQuery, shown, barHeight: shown ? coveredHeight : null, setCoveredHeight }
}
type AutomationListSearch = ReturnType<typeof useAutomationListSearch>

/** The Automations tab's bar under the thumb: search alone, as New automation stays on top. */
export function AutomationListBar({
  search,
  covered
}: {
  search: AutomationListSearch
  /** A page is open over the list: the field lets go of the keyboard. */
  covered: boolean
}) {
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const primary = useContext(NewInSearchBarContext)
  if (!search.shown) {
    return null
  }
  return (
    <BottomSearchBar
      grouped
      value={search.query}
      onChangeText={search.setQuery}
      placeholder={t('automations.mobile.searchAutomations', 'Search automations')}
      bottomInset={insets.bottom}
      aboveNavigationBar
      onCoveredHeightChange={search.setCoveredHeight}
      hidden={covered}
      primary={primary}
    />
  )
}

/** A row's one line: its schedule and project, or what broke its owner. Shared with Home's tab. */
export function automationRowSubtitle(
  row: MobileAutomationRow,
  project: string | undefined,
  t: Translate,
  intlLocale: string
): { subtitle: string; orphan: boolean } {
  const { automation, item, pausedBot } = row
  return item.selector.kind === 'orphan'
    ? { subtitle: automationOrphanIssueText(item.selector.issue, t), orphan: true }
    : {
        subtitle: [
          automationScheduleText(automation, t, intlLocale),
          pausedBot && automationBotPausedLabel(pausedBot, t),
          project
        ]
          .filter(Boolean)
          .join(' · '),
        orphan: false
      }
}

export const automationsEmptyTitle = (t: Translate) =>
  t('automations.mobile.noAutomations', 'No automations yet')
export const automationsEmptyMessage = (t: Translate) =>
  t('automations.mobile.noAutomationsHint', 'Schedule an agent to work on this computer.')
