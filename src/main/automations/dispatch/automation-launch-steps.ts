// How long each step before an automation run is dispatched may take. Each limit is one Orca already
// keeps for that kind of wait; nothing here waits on a person (usage limits, permission questions and
// setup scripts all come after the run is dispatched, or inside terminal delivery, which is untimed).
import type { Automation } from '#shared/automations/automation-definition'
import { resolveWorktreeAddTimeoutMs } from '../../git/worktrees/worktree-operation-options'
import {
  automationRunFailure,
  type AutomationLaunchStepTimeoutCode,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'

/** After its own timeout the precheck's process tree is killed (SIGKILL 2 s later); this is the
 *  margin for it to exit before the run gives up on it, even when its pipes or SSH channel hang. */
export const PRECHECK_EXIT_MARGIN_MS = 15_000

/** Opening an agent's terminal in an existing workspace, as long as Orca waits for a worker's
 *  terminal to reopen after a restart. */
export const TERMINAL_AGENT_START_LIMIT_MS = 90_000

/** A terminal already requested may still open and can't be asked for again, so its answer gets this
 *  long in all; past it the automation's next runs matter more. */
export const REQUESTED_TERMINAL_LIMIT_MS = 10 * 60_000

export function requestedTerminalStep(): AutomationLaunchStep {
  return {
    limitMs: REQUESTED_TERMINAL_LIMIT_MS - TERMINAL_AGENT_START_LIMIT_MS,
    failure: step('terminalDidNotStart', REQUESTED_TERMINAL_LIMIT_MS).failure
  }
}

export type AutomationLaunchStep = { limitMs: number; failure: AutomationRunFailure }

function step(code: AutomationLaunchStepTimeoutCode, limitMs: number): AutomationLaunchStep {
  return {
    limitMs,
    failure: automationRunFailure(code, { seconds: String(Math.round(limitMs / 1000)) })
  }
}

export function precheckStep(timeoutSeconds: number): AutomationLaunchStep {
  return step('precheckDidNotExit', timeoutSeconds * 1000 + PRECHECK_EXIT_MARGIN_MS)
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
    return step('newWorkspaceDidNotStart', resolveWorktreeAddTimeoutMs() + startMs)
  }
  return step(chat ? 'chatDidNotTakeRun' : 'terminalDidNotStart', startMs)
}
