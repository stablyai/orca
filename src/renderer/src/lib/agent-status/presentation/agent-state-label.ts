import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AgentListStatus } from '../../../../../shared/agent-status/presentation/agent-list-status'

/** Return the accessible label shared by every visual agent-state marker. Pass the render's t
 *  where a memoized caller must follow a language switch. */
export function agentStateLabel(state: AgentListStatus, t: Translate = translate): string {
  switch (state) {
    case 'working':
      return t('auto.components.AgentStateDot.working', 'Working')
    case 'monitoring':
      return t('auto.components.AgentStateDot.monitoring', 'Monitoring background tasks')
    case 'blocked':
      return t('auto.components.AgentStateDot.blocked', 'Blocked')
    case 'waiting':
      return t('auto.components.AgentStateDot.waiting', 'Waiting for input')
    case 'interrupted':
      return t('auto.components.AgentStateDot.interrupted', 'Interrupted')
    case 'failed':
      return t('auto.components.AgentStateDot.failed', 'Failed')
    case 'done':
      return t('auto.components.AgentStateDot.done', 'Done')
    case 'idle':
      return t('auto.components.AgentStateDot.idle', 'Idle')
    case 'unverifiable':
      return t('auto.components.AgentStateDot.unverifiable', 'No recent update')
    case 'unconfirmed':
      return t('auto.components.AgentStateDot.unconfirmed', 'Couldn’t confirm')
    case 'permission':
      return t('auto.components.AgentStateDot.permission', 'Needs attention')
  }
}
