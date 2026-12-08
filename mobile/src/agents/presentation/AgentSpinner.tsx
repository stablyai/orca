import { ICON_STROKE } from '../../ui/icon'
import { useState } from 'react'
import { Activity } from 'lucide-react-native'
import type { ViewStyle } from 'react-native'
import type { AgentWorkingMode } from '../../../../src/shared/agent-status/contracts/agent-status-types'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { View } from '../../ui/primitives'
import type { UiColors } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { agentStateLabel } from '../../worktree/agent-lineage/agent-row-display'
import { AgentQuestionIcon, WorkingRing } from './AgentStateDot'

const STATUS_SLOT_SIZE = 12

export type AgentSpinnerStatus = WorktreeStatus | 'blocked' | 'waiting'

// Match desktop sidebar StatusIndicator colors/sizes for the worktree rollup; palette distinguishes moving/alive/completed states.
const agentStatusColors = (
  colors: UiColors
): Record<Exclude<WorktreeStatus, 'permission'>, string> => ({
  working: colors.warning,
  monitoring: colors.warning,
  active: colors.success,
  done: colors.success,
  failed: colors.danger,
  interrupted: colors.mutedForeground,
  unconfirmed: colors.warning,
  inactive: colors.faintForeground
})

/** `status` null is a state not known yet (rows from the phone's store): the slot keeps its width, empty. */
export function AgentSpinner({
  status,
  workingMode
}: {
  status: AgentSpinnerStatus | null
  workingMode?: AgentWorkingMode
}) {
  const [startedEmpty] = useState(status === null)
  if (startedEmpty) {
    return <ArrivingAgentStatus status={status} workingMode={workingMode} />
  }
  return status === null ? (
    <View className={WRAPPER} />
  ) : (
    <AgentStatusGlyph status={status} workingMode={workingMode} />
  )
}

// Mounted with the empty slot, so the motion preference is read before the dot arrives and fades in.
function ArrivingAgentStatus({
  status,
  workingMode
}: {
  status: AgentSpinnerStatus | null
  workingMode?: AgentWorkingMode
}) {
  const reducedMotion = useReducedMotionEnabled()
  if (status === null) {
    return <View className={WRAPPER} />
  }
  return (
    <ArrivalFade animate={reducedMotion === false}>
      <AgentStatusGlyph status={status} workingMode={workingMode} />
    </ArrivalFade>
  )
}

function AgentStatusGlyph({
  status,
  workingMode
}: {
  status: AgentSpinnerStatus
  workingMode?: AgentWorkingMode
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  if (status === 'blocked' || status === 'waiting' || status === 'permission') {
    return (
      <View accessible className={WRAPPER} accessibilityLabel={agentStateLabel(status, t)}>
        <AgentQuestionIcon size={STATUS_SLOT_SIZE} />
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
        className={WRAPPER}
        accessibilityLabel={t('components.agentSpinner.monitoring', 'Monitoring background tasks')}
      >
        <Activity strokeWidth={ICON_STROKE} size={STATUS_SLOT_SIZE} color={palette.working} />
      </View>
    )
  }

  if (status === 'unconfirmed') {
    return (
      <View
        className={WRAPPER}
        accessibilityLabel={t('components.agentSpinner.unconfirmed', 'Couldn’t confirm')}
      >
        <View className="size-2 rounded-full border-[1.5px] border-dashed border-warning" />
      </View>
    )
  }

  if (status === 'working') {
    return (
      <View className={WRAPPER}>
        <WorkingRing color={color} style={WORKING_RING} />
      </View>
    )
  }

  return (
    <View className={WRAPPER}>
      <View className="size-2 rounded-full" style={{ backgroundColor: color }} />
    </View>
  )
}

// Match desktop 12px shell/8px glyph so row baseline remains stable through status transitions.
const WRAPPER = 'size-3 items-center justify-center'

// WorkingRing's Animated.View takes no className.
const WORKING_RING: ViewStyle = { width: 8, height: 8, borderRadius: 9999, borderWidth: 2 }
