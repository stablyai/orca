import { areLocalDshHooksInstalled } from '../../../dsh/dsh-turn-start-hook-status'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

/** dsh reports a turn start only through Orca's hook bridge; with it off or not loaded, a brief
 *  receipt must not wait for one (#61718). */
export async function dshTurnStartReachesOrca(
  pane: { connectionId?: string | null; wslDistro?: string | null } | undefined,
  runsInWsl: boolean,
  settings: AgentStatusHooksSettings
): Promise<boolean> {
  // Why local only: SSH and WSL panes load the bridge from their own host's DSH profiles.
  if (!pane || pane.connectionId || pane.wslDistro || runsInWsl) {
    return false
  }
  return isAgentStatusHooksEnabledForAgent(settings, 'dsh') && (await areLocalDshHooksInstalled())
}
