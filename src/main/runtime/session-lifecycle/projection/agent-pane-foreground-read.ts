import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess
} from '../../../../shared/agent-status/process/agent-process-recognition'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'

type ForegroundReads = {
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  confirmForegroundProcess?: (ptyId: string) => Promise<string | null>
}

/** Whether `agent` is in front of the pane, from a fresh read: cached names flap to shells, and a
 *  bare node may be an npm CLI. */
export async function readAgentPaneForeground(
  controller: ForegroundReads | null | undefined,
  ptyId: string,
  agent: TuiAgent | readonly TuiAgent[]
): Promise<boolean | 'unchecked' | 'team'> {
  if (!controller) {
    return 'unchecked'
  }
  const matches = (recognized: string | undefined) =>
    Array.isArray(agent) ? agent.some((a) => a === recognized) : recognized === agent
  const name = await controller.getForegroundProcess(ptyId).catch(() => null)
  const named = recognizeAgentProcess(name)?.agent
  if (matches(named) && named !== 'claude-agent-teams') {
    return true
  }
  const fresh = (await controller.confirmForegroundProcess?.(ptyId).catch(() => null)) ?? null
  // No read, or only a bare node that an npm CLI also shows as, is no evidence either way.
  if (fresh === null && (name === null || isAgentForegroundWrapperProcess(name))) {
    return 'unchecked'
  }
  // An Agent Teams lead shows as `Orca`; restarting it would orphan its teammates.
  const recognized = recognizeAgentProcess(fresh)?.agent
  return recognized === 'claude-agent-teams' ? 'team' : matches(recognized)
}

export async function isClaudePaneForegroundMovable(
  controller: ForegroundReads | null | undefined,
  ptyId: string,
  sessionId: string | undefined,
  currentSessionId: string | undefined,
  isTeam: boolean,
  skipForegroundCheck = false
): Promise<boolean> {
  if (!sessionId || currentSessionId !== sessionId || isTeam) {
    return false
  }
  return (
    skipForegroundCheck || (await readAgentPaneForeground(controller, ptyId, 'claude')) === true
  )
}

export async function isAgyTerminalForegroundMovable(
  paneKey: string | null,
  ptyId: string,
  expectedSessionId: string | null,
  currentSessionId: string | null,
  requireSession: boolean,
  agyInFront: (ptyId: string) => Promise<boolean | 'unchecked' | 'team'>,
  onNotRunning?: () => void
): Promise<boolean> {
  if ((requireSession && !expectedSessionId) || currentSessionId !== expectedSessionId) {
    return false
  }
  if (paneKey && (await agyTerminalIsForeign(paneKey))) {
    return false
  }
  const running = await agyInFront(ptyId)
  if (running === false) {
    onNotRunning?.()
  }
  return running === true
}
