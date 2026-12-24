import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { agentComposerHoldsUnsentText } from './agent-composer-unsent-text'

const COMPOSER_OCCUPIED = 'agent_prompt_composer_not_empty'

/** Whether the composer provably holds unsent text, a parked paste's chip included. A screen
 *  that isn't whole and current, or shows no known composer, proves nothing. */
export function agentComposerProvablyOccupied(
  state: RuntimeHeadlessTerminal | null,
  ptyOutputSequence: number,
  agent: TerminalAgent | null
): boolean {
  if (
    !state ||
    state.unrepaintedReflowGrid !== undefined ||
    state.outputSequence < ptyOutputSequence ||
    state.emulator.isSynchronizedOutput
  ) {
    return false
  }
  const cursor = state.emulator.getCursorLineContext()
  // Text right of the cursor may be a suggestion, which NO_COLOR paints without its dim.
  const typed = cursor && { ...cursor, afterCursor: '', rawAfterCursor: '' }
  // Why: this has no cap, so a misread draft blocks the dispatch for as long as it shows.
  return agentComposerHoldsUnsentText(typed, agent)
}

export function assertAgentComposerEmpty(
  handle: string,
  ...composer: Parameters<typeof agentComposerProvablyOccupied>
): void {
  if (agentComposerProvablyOccupied(...composer)) {
    throw new OrchestrationError(
      COMPOSER_OCCUPIED,
      `The agent in terminal ${handle} has unsent text in its input box, so the task was not typed there. Submit or clear that text, or use another terminal, then dispatch again.`
    )
  }
}

/** Thrown before a prompt's first write, so nothing was typed. */
export function isComposerOccupiedRefusal(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === COMPOSER_OCCUPIED
}
