// How long each step before an automation run is dispatched may take. Each limit is one Orca already
// keeps for that kind of wait; nothing here waits on a person (usage limits, permission questions and
// setup scripts all come after the run is dispatched, or inside terminal delivery, which is untimed).
import type { Automation } from '../../../shared/automations/automation-definition'
import { WORKTREE_ADD_TIMEOUT_MS } from '../../git/worktrees/worktree-operation-options'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'

/** After its own timeout the precheck's process tree is killed (SIGKILL 2 s later); this is the
 *  margin for it to exit before the run gives up on it, even when its pipes or SSH channel hang. */
export const PRECHECK_EXIT_MARGIN_MS = 15_000

/** Opening an agent's terminal in an existing workspace, as long as Orca waits for a worker's
 *  terminal to reopen after a restart. */
export const TERMINAL_AGENT_START_LIMIT_MS = 90_000

export type AutomationLaunchStep = { limitMs: number; timedOut: string }

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)} s`
}

export function precheckStep(timeoutSeconds: number): AutomationLaunchStep {
  const limitMs = timeoutSeconds * 1000 + PRECHECK_EXIT_MARGIN_MS
  return { limitMs, timedOut: `Precheck did not exit within ${seconds(limitMs)}.` }
}

/** Handing the run to its agent: a chat takes the prompt, or a terminal opens; a new workspace is
 *  created first. */
export function dispatchStep(
  automation: Pick<Automation, 'surface' | 'workspaceMode'>,
  toBot: boolean
): AutomationLaunchStep {
  const chat = toBot || automation.surface === 'chat'
  const startMs = chat ? STRUCTURED_AGENT_SESSION_START_WAIT_MS : TERMINAL_AGENT_START_LIMIT_MS
  if (!toBot && automation.workspaceMode === 'new_per_run') {
    const limitMs = WORKTREE_ADD_TIMEOUT_MS + startMs
    return {
      limitMs,
      timedOut: `The new workspace and its agent did not start within ${seconds(limitMs)}.`
    }
  }
  return {
    limitMs: startMs,
    timedOut: chat
      ? `The agent's chat did not take this run within ${seconds(startMs)}.`
      : `The agent's terminal did not start within ${seconds(startMs)}.`
  }
}
