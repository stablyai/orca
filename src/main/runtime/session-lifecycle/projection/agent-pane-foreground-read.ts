import type { ForegroundRefusal } from '../../../providers/accounts/automatic-switch-adapter'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess
} from '../../../../shared/agent-status/process/agent-process-recognition'

type ForegroundReads = {
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  confirmForegroundProcess?: (ptyId: string) => Promise<string | null>
}

/** Whether `agent` is in front of the pane, from a fresh read: cached names flap to shells, and a
 *  bare node may be an npm CLI. */
export async function readAgentPaneForeground(
  controller: ForegroundReads | null | undefined,
  ptyId: string,
  agent: TuiAgent,
  move?: 'initial' | 'retry'
): Promise<boolean | 'unchecked' | 'team' | 'tmux'> {
  if (!controller) {
    return 'unchecked'
  }
  const name =
    move === 'retry' ? null : await controller.getForegroundProcess(ptyId).catch(() => null)
  const named = recognizeAgentProcess(name)?.agent
  if (named === agent && named !== 'claude-agent-teams') {
    return true
  }
  const fresh = (await controller.confirmForegroundProcess?.(ptyId).catch(() => null)) ?? null
  if (move && fresh === 'tmux') {
    return 'tmux'
  }
  // No read, or only a bare node that an npm CLI also shows as, is no evidence either way.
  if (fresh === null && (move || name === null || isAgentForegroundWrapperProcess(name, agent))) {
    return 'unchecked'
  }
  // An Agent Teams lead shows as `Orca`; restarting it would orphan its teammates.
  const recognized = recognizeAgentProcess(fresh)?.agent
  return recognized === 'claude-agent-teams' ? 'team' : recognized === agent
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
