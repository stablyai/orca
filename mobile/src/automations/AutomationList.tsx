import { automationOrphanIssueText } from './automation-orphan-issue-copy'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { CalendarClock } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { EmptyState } from '../ui/components/EmptyState'
import { ListSection } from '../ui/components/ListSection'
import { Switch } from '../ui/components/Switch'
import { View } from '../ui/primitives'
import { automationScheduleText } from './automation-schedule-label'
import { AutomationRow } from './AutomationRow'
import type { MobileAutomationRow } from './automation-reply-schema'

export function AutomationList(props: {
  rows: MobileAutomationRow[]
  loaded: boolean
  disabled: boolean
  projectName: (automation: MobileAutomationRow['automation']) => string | undefined
  onCreate: () => void
  onOpen: (row: MobileAutomationRow) => void
  onToggle: (row: MobileAutomationRow, enabled: boolean) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  if (!props.loaded) {
    // MobileStateView, not EmptyState: it draws the loading state.
    return (
      <MobileStateView
        loading
        title={t('automations.mobile.loadingAutomations', 'Loading automations…')}
      />
    )
  }
  if (props.rows.length === 0) {
    return (
      <EmptyState
        icon={CalendarClock}
        title={automationsEmptyTitle(t)}
        body={automationsEmptyMessage(t)}
        action={
          props.disabled
            ? undefined
            : {
                label: t('automations.mobile.newAutomation', 'New automation'),
                onPress: props.onCreate
              }
        }
      />
    )
  }
  return (
    <ListSection first>
      {props.rows.map((row) => {
        const { automation } = row
        const { subtitle, orphan } = automationRowSubtitle(
          row,
          props.projectName(automation),
          t,
          intlLocale
        )
        return (
          // AutomationRow, not ListRow: a missing owner's subtitle is in the danger colour.
          <AutomationRow
            key={automation.id}
            title={automation.name}
            subtitle={subtitle}
            subtitleTone={orphan ? 'danger' : 'muted'}
            leading={{
              kind: 'custom',
              node: (
                <View className="size-10 items-center justify-center rounded-md bg-fill">
                  <MobileAgentIcon agentId={automation.agentId} size={20} />
                </View>
              )
            }}
            accessibilityLabel={`${automation.name}, ${subtitle}`}
            onPress={() => props.onOpen(row)}
            // A Switch beside the row's own press, which opens the automation.
            trailing={
              <Switch
                accessibilityLabel={t(
                  'automations.mobile.runOnSchedule',
                  'Run {{name}} on schedule',
                  { name: automation.name }
                )}
                value={automation.enabled}
                onValueChange={(enabled) => props.onToggle(row, enabled)}
                disabled={props.disabled}
              />
            }
          />
        )
      })}
    </ListSection>
  )
}

/** A row's one line: its schedule and project, or what broke its owner. Shared with Home's tab. */
export function automationRowSubtitle(
  row: MobileAutomationRow,
  project: string | undefined,
  t: Translate,
  intlLocale: string
): { subtitle: string; orphan: boolean } {
  const { automation, item } = row
  return item.selector.kind === 'orphan'
    ? { subtitle: automationOrphanIssueText(item.selector.issue, t), orphan: true }
    : {
        subtitle: [automationScheduleText(automation, t, intlLocale), project]
          .filter(Boolean)
          .join(' · '),
        orphan: false
      }
}

export const automationsEmptyTitle = (t: Translate) =>
  t('automations.mobile.noAutomations', 'No automations yet')
export const automationsEmptyMessage = (t: Translate) =>
  t('automations.mobile.noAutomationsHint', 'Schedule an agent to work on this computer.')
