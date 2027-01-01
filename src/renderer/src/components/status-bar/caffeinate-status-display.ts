import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ComputerAwakeMode,
  ComputerAwakeReason
} from '#shared/app-lifecycle/computer-awake-mode'
import { getAgentAwakeModeLabel } from '../settings/agents/behavior/agent-awake-copy'

function activityLabel(active: boolean, t: Translate = translate): string {
  return active
    ? t('auto.components.status.bar.CaffeinateStatusSegment.active', 'Active')
    : t('auto.components.status.bar.CaffeinateStatusSegment.inactive', 'Inactive')
}

export function formatCaffeinateStatusText(
  mode: ComputerAwakeMode,
  active: boolean,
  keepAwakeForTerminals: boolean,
  t: Translate = translate
): string {
  const sourceLabel =
    mode === 'off' && keepAwakeForTerminals
      ? t('auto.components.status.bar.CaffeinateStatusSegment.terminalsLabel', 'Terminals')
      : getAgentAwakeModeLabel(mode, t)
  return `${sourceLabel} · ${activityLabel(active, t)}`
}

export function formatCaffeinateTooltip(
  mode: ComputerAwakeMode,
  active: boolean,
  reasons: readonly ComputerAwakeReason[],
  keepAwakeForTerminals: boolean,
  t: Translate = translate
): string {
  if (mode === 'on') {
    return t(
      'auto.components.status.bar.CaffeinateStatusSegment.tooltipOn',
      'Keep computer awake: On'
    )
  }
  if (active) {
    const hasAgents = reasons.includes('agent')
    const hasTerminals = reasons.includes('terminal')
    if (hasAgents && hasTerminals) {
      return t(
        'auto.components.status.bar.CaffeinateStatusSegment.tooltipActiveAgentsAndTerminals',
        'Keep computer awake: Active (Agents and terminal processes)'
      )
    }
    if (hasTerminals) {
      return t(
        'auto.components.status.bar.CaffeinateStatusSegment.tooltipActiveTerminals',
        'Keep computer awake: Active (Terminal processes)'
      )
    }
    if (hasAgents) {
      return t(
        'auto.components.status.bar.CaffeinateStatusSegment.tooltipActiveAgents',
        'Keep computer awake: Active (Agents)'
      )
    }
    return t(
      'auto.components.status.bar.CaffeinateStatusSegment.tooltipAutoActive',
      'Keep computer awake: Active'
    )
  }
  if (mode === 'auto' || keepAwakeForTerminals) {
    return t(
      'auto.components.status.bar.CaffeinateStatusSegment.tooltipAutoIdle',
      'Keep computer awake: Idle'
    )
  }
  return t(
    'auto.components.status.bar.CaffeinateStatusSegment.tooltipOff',
    'Keep computer awake: Off'
  )
}
