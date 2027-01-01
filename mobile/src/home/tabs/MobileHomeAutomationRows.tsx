import { ChevronRight } from 'lucide-react-native'
import { memo } from 'react'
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
import { MOBILE_SWITCH_WIDTH, MobileSwitch } from '../../components/controls/MobileSwitch'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { LitRow } from '../../components/list/LitRow'
import { useMobileTuiAgentLabel } from '../../agents/use-mobile-tui-agent-label'
import { useAutomationBeside } from '../../navigation/open-beside'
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
}) {
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(listSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { automation } = props.row
  const agentLabel = useMobileTuiAgentLabel(automation.agentId)
  const lit = useAutomationBeside() === automation.id
  const { subtitle, orphan } = automationRowSubtitle(props.row, props.project, t, intlLocale)
  return (
    // Siblings, not nested, so screen readers reach the switch apart from the row.
    <View>
      {lit ? <LitRow onGroup /> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${automation.name}, ${agentLabel}, ${subtitle}`}
        aria-current={lit || undefined}
        onPress={() => props.onOpen(automation.id)}
        style={({ pressed }) => [list.row, styles.besideSwitch, pressed && list.rowPressed]}
      >
        <View style={list.text}>
          <Text style={list.title} numberOfLines={1}>
            {automation.name}
          </Text>
          <View style={styles.subtitleLine}>
            {orphan ? null : <MobileAgentIcon agentId={automation.agentId} size={12} />}
            <Text
              style={[list.subtitle, styles.subtitle, orphan && { color: colors.statusRed }]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          </View>
        </View>
      </Pressable>
      <View style={[list.trailing, styles.switch]}>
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

/** A recent run with its outcome and age; tap opens the run. */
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
  const lit = useAutomationBeside() === run.id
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
      aria-current={lit || undefined}
      onPress={() => props.onOpen(run.automationId, run.id)}
      style={({ pressed }) => [list.row, pressed && list.rowPressed]}
    >
      {lit ? <LitRow onGroup /> : null}
      <View style={list.status}>
        <AgentSpinner status={runSpinnerStatus(run)} />
      </View>
      <View style={list.text}>
        <Text style={list.title} numberOfLines={1}>
          {run.title}
        </Text>
        <Text style={list.subtitle} numberOfLines={2}>
          {reason ? `${status} · ${reason}` : status}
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
  besideSwitch: { paddingRight: spacing.md + MOBILE_SWITCH_WIDTH + LIST_ROW_PADDING },
  // Full height with the gap beside it, so a near miss of the switch does not open the row.
  switch: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    alignSelf: 'auto',
    paddingLeft: spacing.md
  }
}))
