import { useState } from 'react'
import { Activity, Moon } from 'lucide-react-native'
import { View } from 'react-native'
import type { AgentWorkingMode } from '../../../../src/shared/agent-status/contracts/agent-status-types'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { agentStateLabel } from '../../worktree/agent-lineage/agent-row-display'
import { AGENT_FAILURE_COLOR, AgentQuestionIcon, WorkingRing } from './AgentStateDot'

const STATUS_SLOT_SIZE = 12
const LARGE_QUESTION_SIZE = 18

export type AgentSpinnerStatus = WorktreeStatus | 'blocked' | 'waiting'

// Match desktop sidebar StatusIndicator colors/sizes for the worktree rollup; palette distinguishes moving/alive/completed states.
const agentStatusColors = (
  colors: MobilePalette
): Record<Exclude<WorktreeStatus, 'permission'>, string> => ({
  working: colors.agentWorking,
  monitoring: colors.agentWorking,
  active: colors.agentDone,
  done: colors.agentDone,
  failed: AGENT_FAILURE_COLOR,
  interrupted: colors.textMuted,
  unconfirmed: colors.statusAmber,
  inactive: 'rgba(115,115,115,0.4)'
})

const QUIET_STATUSES: ReadonlySet<WorktreeStatus> = new Set(['active', 'done', 'inactive'])

type AgentSpinnerProps = {
  sleeping?: boolean
  status: AgentSpinnerStatus | null
  workingMode?: AgentWorkingMode
  paused?: boolean
  visibilityKey?: string
  /** Turns the working ring with every other `inStep` ring. */
  inStep?: boolean
  /** For columns with room: a "?" needs more size than a dot to read. */
  largeQuestion?: boolean
}

/** `status` null is a state not known yet (rows from the phone's store): the slot keeps its width, empty. */
export function AgentSpinner(props: AgentSpinnerProps) {
  const styles = useThemedStyles(stylesSheet)
  const [startedEmpty] = useState(props.status === null)
  if (startedEmpty) {
    return <ArrivingAgentStatus {...props} />
  }
  return props.status === null ? (
    <View style={styles.wrapper} />
  ) : (
    <AgentStatusGlyph {...props} status={props.status} />
  )
}

// Mounted with the empty slot, so the motion preference is read before the dot arrives and fades in.
function ArrivingAgentStatus(props: AgentSpinnerProps) {
  const styles = useThemedStyles(stylesSheet)
  const reducedMotion = useReduceMotion()
  if (props.status === null) {
    return <View style={styles.wrapper} />
  }
  return (
    <ArrivalFade animate={reducedMotion === false}>
      <AgentStatusGlyph {...props} status={props.status} />
    </ArrivalFade>
  )
}

function AgentStatusGlyph({
  status,
  sleeping = false,
  workingMode,
  paused,
  visibilityKey,
  inStep,
  largeQuestion
}: AgentSpinnerProps & { status: AgentSpinnerStatus }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  if (status === 'blocked' || status === 'waiting' || status === 'permission') {
    return (
      <View
        accessible
        style={largeQuestion ? styles.largeQuestion : styles.wrapper}
        accessibilityLabel={agentStateLabel(status, t)}
      >
        <AgentQuestionIcon size={largeQuestion ? LARGE_QUESTION_SIZE : STATUS_SLOT_SIZE} />
      </View>
    )
  }

  const monitoring =
    status === 'monitoring' || (status === 'working' && workingMode === 'monitoring')

  const palette = agentStatusColors(colors)
  const color = palette[status] ?? palette.inactive

  if (monitoring) {
    return (
      <View
        accessible
        style={styles.wrapper}
        accessibilityLabel={t('components.agentSpinner.monitoring', 'Monitoring background tasks')}
      >
        <Activity size={STATUS_SLOT_SIZE} color={palette.working} />
      </View>
    )
  }

  if (status === 'unconfirmed') {
    return (
      <View
        style={styles.wrapper}
        accessibilityLabel={t('components.agentSpinner.unconfirmed', 'Couldn’t confirm')}
      >
        <View style={styles.dashedRing} />
      </View>
    )
  }

  if (status === 'working') {
    return (
      <View style={styles.wrapper}>
        <WorkingRing
          size={STATUS_SLOT_SIZE}
          paused={paused}
          visibilityKey={visibilityKey}
          inStep={inStep}
        />
      </View>
    )
  }

  if (sleeping && QUIET_STATUSES.has(status)) {
    return (
      <View
        accessible
        accessibilityRole="image"
        style={styles.wrapper}
        accessibilityLabel={t('components.agentSpinner.sleeping', 'Sleeping')}
      >
        <Moon size={STATUS_SLOT_SIZE} color={colors.textMuted} accessible={false} aria-hidden />
      </View>
    )
  }

  return (
    <View style={styles.wrapper}>
      <View style={[styles.dot, { backgroundColor: color }]} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Match desktop 12px shell/8px glyph so row baseline remains stable through status transitions.
  wrapper: {
    width: STATUS_SLOT_SIZE,
    height: STATUS_SLOT_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  largeQuestion: { width: LARGE_QUESTION_SIZE, height: LARGE_QUESTION_SIZE },
  dot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill
  },
  dashedRing: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: agentStatusColors(colors).unconfirmed
  }
}))
