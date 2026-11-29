import { expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  MAX_CHILD_REPLACEMENTS_PER_MESSAGE,
  StructuredAgentSessionChildReplacements
} from './structured-agent-session-child-replacements'

it('fails a message whose agent keeps being replaced, instead of restarting it without end (#52673)', async () => {
  const session = { child: { generation: 0 } } as unknown as StructuredAgentSessionHostSession
  let starts = 0
  const replacements = new StructuredAgentSessionChildReplacements(() => ({
    // Every retirement finds the fresh agent outgrown again, as a launch that never fits would.
    retireOutgrownChild: async () => {
      session.child = { generation: ++starts } as never
    },
    logger: { warn: () => {} } as never
  }))
  const next = { clientMessageId: 'tidy-up-prompt' } as AgentJournalSubmission
  const answers: unknown[] = []
  for (let pass = 0; pass <= MAX_CHILD_REPLACEMENTS_PER_MESSAGE; pass++) {
    answers.push(await replacements.retire(session, 'session-1', next))
  }
  expect(answers.slice(0, MAX_CHILD_REPLACEMENTS_PER_MESSAGE)).toEqual([null, null, null])
  expect(answers.at(-1)).toMatchObject({
    startKey: 'tidy-up-prompt',
    cause: { failure: { kind: 'restartFailed' } }
  })
  // A kept agent is no replacement, and another message has its own allowance.
  const kept = new StructuredAgentSessionChildReplacements(() => ({
    retireOutgrownChild: async () => {},
    logger: { warn: () => {} } as never
  }))
  for (let pass = 0; pass < 10; pass++) {
    expect(await kept.retire(session, 'session-1', next)).toBeNull()
  }
})
