import { automationRunFailed } from '../../automations/automation-attention'
import { ChevronRight } from 'lucide-react-native'
import { memo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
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
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { mobileTuiAgentLabel } from '../../agents/mobile-tui-agents'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { homeListStylesSheet as listSheet } from '../home-list-styles'

/** A scheduled automation, as the Automations page draws it: its name, one line of schedule and
 *  project, and the switch that pauses or resumes it. Tap opens its page. */
export const MobileHomeAutomationRow = memo(function MobileHomeAutomationRow(props: {
  row: MobileAutomationRow
  project: string | undefined
  enabled: boolean
  disabled: boolean
  onToggle: (row: MobileAutomationRow, enabled: boolean) => void
  onOpen: (automationId: string) => void
  /** In place of the page's schedule line, e.g. when it next runs or how its last run went. */
  subtitle?: string
  /** The subtitle reads as a failure. */
  alert?: boolean
  /** Kept whole after the subtitle, which shortens first on a narrow phone. */
  subtitleEnd?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(listSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [pressed, setPressed] = useState(false)
  const { automation } = props.row
  const schedule = automationRowSubtitle(props.row, props.project, t, intlLocale)
  const subtitle = props.subtitle ?? schedule.subtitle
  const alert = props.subtitle === undefined ? schedule.orphan : props.alert === true
  const end = props.subtitle === undefined ? undefined : props.subtitleEnd
  return (
    // Siblings, not nested, so screen readers reach the switch apart from the row.
    <View style={[list.row, pressed && list.rowPressed]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          automation.name,
          mobileTuiAgentLabel(automation.agentId),
          subtitle,
          end
        ]
          .filter(Boolean)
          .join(', ')}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        onPress={() => props.onOpen(automation.id)}
        style={list.text}
      >
        <Text style={list.title} numberOfLines={1}>
          {automation.name}
        </Text>
        <View style={styles.subtitleLine}>
          {schedule.orphan ? null : <MobileAgentIcon agentId={automation.agentId} size={12} />}
          <Text
            style={[list.subtitle, styles.subtitle, alert && { color: colors.statusRed }]}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
          {end ? (
            <Text style={[list.subtitle, styles.subtitleEnd]} numberOfLines={1}>
              {`· ${end}`}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View style={list.trailing}>
        <MobileSwitch
          value={props.enabled}
          onValueChange={(value) => props.onToggle(props.row, value)}
          disabled={props.disabled}
          accessibilityLabel={t('automations.mobile.runOnSchedule', 'Run {{name}} on schedule', {
            name: automation.name
          })}
        />
      </View>
    </View>
  )
})

/** A run with its outcome and age; tap opens the run. */
export const MobileHomeAutomationRunRow = memo(function MobileHomeAutomationRunRow(props: {
  run: MobileAutomationRun
  now: number
  onOpen: (automationId: string, runId: string) => void
}) {
  const list = useThemedStyles(listSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { run } = props
  const status = automationRunStatusLabel(run.status, t)
  const reason = automationRunErrorText(run, t)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('automations.mobile.runSummary', '{{title}}, {{status}}, {{date}}', {
        title: run.title,
        status,
        date: automationDate(run.scheduledFor, t, intlLocale)
      })}
      onPress={() => props.onOpen(run.automationId, run.id)}
      style={({ pressed }) => [list.row, pressed && list.rowPressed]}
    >
      <View style={list.status}>
        <AgentSpinner status={runSpinnerStatus(run)} />
      </View>
      <View style={list.text}>
        <Text style={list.title} numberOfLines={1}>
          {run.title}
        </Text>
        <Text style={list.subtitle} numberOfLines={2}>
          <Text style={automationRunFailed(run.status) && { color: colors.statusRed }}>
            {status}
          </Text>
          {reason ? ` · ${reason}` : null}
        </Text>
      </View>
      <View style={list.trailing}>
        <Text style={list.meta} numberOfLines={1}>
          {formatTimeAgo(run.startedAt ?? run.scheduledFor, props.now, t)}
        </Text>
        <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
      </View>
    </Pressable>
  )
})

function runSpinnerStatus(run: MobileAutomationRun) {
  if (runMatchesOutcome(run, 'active')) {
    return 'working'
  }
  if (run.status === 'completed') {
    return 'done'
  }
  return run.status === 'dispatch_failed' ? 'failed' : 'inactive'
}

const stylesSheet = themedStyleSheet(() => ({
  subtitleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  subtitle: { flexShrink: 1 },
  subtitleEnd: { flexShrink: 0 }
}))
