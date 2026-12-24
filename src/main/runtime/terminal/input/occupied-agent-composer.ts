import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { hasComposerDraft } from '../wait/terminal-delivery-hold'

/** Throws when the composer provably holds unsent text, a parked paste's chip included. A screen
 *  that isn't whole and current, or shows no known composer, proves nothing. */
export function assertAgentComposerEmpty(
  handle: string,
  state: RuntimeHeadlessTerminal | null,
  ptyOutputSequence: number,
  agent: TerminalAgent | null
): void {
  if (
    !state ||
    state.unrepaintedReflowGrid !== undefined ||
    state.outputSequence < ptyOutputSequence ||
    state.emulator.isSynchronizedOutput
  ) {
    return
  }
  const cursor = state.emulator.getCursorLineContext()
  // Text right of the cursor may be a suggestion, which NO_COLOR paints without its dim.
  if (hasComposerDraft(agent, cursor && { ...cursor, afterCursor: '', rawAfterCursor: '' })) {
    throw new OrchestrationError(
      'agent_prompt_composer_not_empty',
      `The agent in terminal ${handle} has unsent text in its input box, so the task was not typed there. Submit or clear that text, or use another terminal, then dispatch again.`
    )
  }
}
