import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE,
  isAgentSessionRestartContinuationPrompt
} from './agent-session-restart-continuation'

// Orca may send the continuation more than once; a repeat must cost the agent one short reply.
describe('restart continuation prompt', () => {
  it.each([
    AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
    AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
  ])('tells an agent that already continued to say so and stop: %s', (message) => {
    expect(message).toMatch(
      /If you already finished or already continued after this restart, say so in one line and stop\.$/
    )
  })

  it("recognizes this build's prompts and the ones earlier builds sent", () => {
    expect(
      isAgentSessionRestartContinuationPrompt(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)
    ).toBe(true)
    const earlier =
      "Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked."
    expect(isAgentSessionRestartContinuationPrompt(earlier)).toBe(true)
    expect(isAgentSessionRestartContinuationPrompt('Please continue')).toBe(false)
  })
})
