import type { ForegroundRefusal } from '../../../providers/accounts/automatic-switch-adapter'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  confirmAgentForeground,
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess
} from '../../../../shared/agent-status/process/agent-process-recognition'

type ForegroundReads = {
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  confirmForegroundProcess?: (ptyId: string) => Promise<string | null>
}

/** Only a listing may trust a cached match. */
export async function readAgentPaneForeground(
  controller: ForegroundReads | null | undefined,
  ptyId: string,
  agent: TuiAgent,
  move?: 'initial' | 'retry'
): Promise<boolean | 'unchecked' | 'team' | 'tmux'> {
  if (!controller) {
    return 'unchecked'
  }
  if (move) {
    return confirmAgentForeground(controller, ptyId, agent)
  }
  const name = await controller.getForegroundProcess(ptyId).catch(() => null)
  const named = recognizeAgentProcess(name)?.agent
  if (named === agent && named !== 'claude-agent-teams') {
    return true
  }
  const running = await confirmAgentForeground(controller, ptyId, agent)
  if (running === 'unchecked' && name !== null && !isAgentForegroundWrapperProcess(name)) {
    return false
  }
  return running === 'tmux' ? false : running
}

export function paneMoveForeground(
  running: Awaited<ReturnType<typeof readAgentPaneForeground>>,
  move?: 'initial' | 'retry'
): boolean | ForegroundRefusal {
  if (!move || running === true) {
    return running === true
  }
  if (running === 'tmux') {
    return 'foreground_tmux'
  }
  if (running === 'team') {
    return 'team_lead'
  }
  return running === 'unchecked' ? 'foreground_unknown' : 'foreground_other'
}
