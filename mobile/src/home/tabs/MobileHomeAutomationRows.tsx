import type {
  MobileAutomationRow,
  MobileAutomationRun
} from '../../automations/automation-reply-schema'
import {
  automationDate,
  automationRunErrorText,
  automationRunStatusLabel,
  runMatchesOutcome
} from '../../automations/automation-run-presentation'
import { automationRowSubtitle } from '../../automations/AutomationList'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { mobileTuiAgentLabel } from '../../agents/mobile-tui-agents'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { Switch } from '../../ui/components/Switch'
import { Text } from '../../ui/components/Text'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { HomeRow, HomeRowSeparator } from '../home-row'

/** A scheduled automation, as the Automations page draws it: its name, one line of schedule and
 *  project, and the switch that pauses or resumes it. Tap opens the page. */
export function MobileHomeAutomationRow(props: {
  row: MobileAutomationRow
  project: string | undefined
  enabled: boolean
  disabled: boolean
  separator?: boolean
  onToggle: (enabled: boolean) => void
  onOpen: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { automation } = props.row
  const { subtitle, orphan } = automationRowSubtitle(props.row, props.project, t, intlLocale)
  return (
    // Siblings, not nested, so screen readers reach the switch apart from the row.
    <View className="flex-row items-center">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${automation.name}, ${mobileTuiAgentLabel(automation.agentId)}, ${subtitle}`}
        onPress={props.onOpen}
        className="absolute inset-0"
      >
        {({ pressed }) => (
          <MotionSurface className="flex-1" style={pressFillStyle(pressed, colors.fillPressed)} />
        )}
      </Pressable>
      <View pointerEvents="none" className="min-w-0 flex-1 py-3 pl-4">
        <Text variant="headline" numberOfLines={1}>
          {automation.name}
        </Text>
        <View className="flex-row items-center gap-1">
          {orphan ? null : <MobileAgentIcon agentId={automation.agentId} size={16} />}
          <Text
            variant="subhead"
            tone={orphan ? 'danger' : 'muted'}
            numberOfLines={1}
            className="shrink"
          >
            {subtitle}
          </Text>
        </View>
      </View>
      <View className="px-4">
        <Switch
          value={props.enabled}
          onValueChange={props.onToggle}
          disabled={props.disabled}
          accessibilityLabel={t('automations.mobile.runOnSchedule', 'Run {{name}} on schedule', {
            name: automation.name
          })}
        />
      </View>
      {props.separator ? <HomeRowSeparator inset={16} /> : null}
    </View>
  )
}

/** A recent run with its outcome and age; tap opens the page. */
export function MobileHomeAutomationRunRow(props: {
  run: MobileAutomationRun
  now: number
  separator?: boolean
  onOpen: () => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { run } = props
  const status = automationRunStatusLabel(run.status, t)
  const reason = automationRunErrorText(run, t)
  return (
    <HomeRow
      accessibilityLabel={t('automations.mobile.runSummary', '{{title}}, {{status}}, {{date}}', {
        title: run.title,
        status,
        date: automationDate(run.scheduledFor, t, intlLocale)
      })}
      onPress={props.onOpen}
      leading={
        <View className="size-6 items-center justify-center">
          <AgentSpinner status={runSpinnerStatus(run)} />
        </View>
      }
      title={run.title}
      subtitle={reason ? `${status} · ${reason}` : status}
      subtitleLines={2}
      meta={formatTimeAgo(run.startedAt ?? run.scheduledFor, props.now, t)}
      navigates
      separator={props.separator}
      separatorInset={RUN_TEXT_INSET}
    />
  )
}

// 16 + the 24 status slot + 12.
const RUN_TEXT_INSET = 52

function runSpinnerStatus(run: MobileAutomationRun) {
  if (runMatchesOutcome(run, 'active')) {
    return 'working'
  }
  if (run.status === 'completed') {
    return 'done'
  }
  return run.status === 'dispatch_failed' ? 'failed' : 'inactive'
}
