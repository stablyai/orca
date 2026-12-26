import type { AppState } from '../../types'
import {
  agentCliPolicy,
  effectiveAgentCliUpdateMode
} from '../../../../../shared/updater/agent-cli-update-mode'

export function selectAgentCliMode({
  settings,
  orcaProfileAuthStatus
}: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>) {
  return effectiveAgentCliUpdateMode(settings, agentCliPolicy(orcaProfileAuthStatus))
}
