import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { agentComposerHoldsTextAtCursor, composerDraftCursor } from './agent-composer-unsent-text'

const COMPOSER_OCCUPIED = 'agent_prompt_composer_not_empty'

/** Whether the composer provably holds unsent text, a parked paste's chip included. A screen
 *  that isn't whole and current, or shows no known composer, proves nothing. */
export function agentComposerProvablyOccupied(
  state: RuntimeHeadlessTerminal | null,
  ptyOutputSequence: number,
  agent: TerminalAgent | null,
  reportedDraft: boolean | undefined
): boolean {
  if (
    !state ||
    state.unrepaintedReflowGrid !== undefined ||
    state.outputSequence < ptyOutputSequence ||
    state.emulator.isSynchronizedOutput
  ) {
    return false
  }
  // Why: this has no cap, so a misread draft blocks the dispatch for as long as it shows.
  return agentComposerHoldsTextAtCursor(
    composerDraftCursor(state.emulator.getCursorLineContext(), reportedDraft),
    agent
  )
}

export function composerOccupiedRefusal(handle: string): OrchestrationError {
  return new OrchestrationError(
    COMPOSER_OCCUPIED,
    `The agent in terminal ${handle} has unsent text in its input box, so the task was not typed there. Submit or clear that text, or use another terminal, then dispatch again.`
  )
}

/** The agent's own box may be empty under what covers it, so nothing here tells the sender to clear it. */
class AgentInputCoveredRefusal extends OrchestrationError {}

export function inputCoveredRefusal(handle: string): OrchestrationError {
  return new AgentInputCoveredRefusal(COMPOSER_OCCUPIED, `Input refused by ${handle}.`)
}

export function isInputCoveredRefusal(error: unknown): boolean {
  return error instanceof AgentInputCoveredRefusal
}

/** Thrown before a prompt's first write, so nothing was typed. */
export function isComposerOccupiedRefusal(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === COMPOSER_OCCUPIED
}
