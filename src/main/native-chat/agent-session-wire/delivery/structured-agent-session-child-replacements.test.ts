import { expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionOutgrownReason } from '../recovery/structured-agent-session-outgrown-child'
import {
  MAX_CHILD_REPLACEMENTS_PER_MESSAGE,
  StructuredAgentSessionChildReplacements
} from './structured-agent-session-child-replacements'

function rig(reasons: (StructuredAgentSessionOutgrownReason | null)[]) {
  const session = {} as StructuredAgentSessionHostSession
  const replacements = new StructuredAgentSessionChildReplacements(() => ({
    retireOutgrownChild: async () => reasons.shift() ?? null,
    logger: { warn: () => {} } as never
  }))
  const next = { clientMessageId: 'tidy-up-prompt' } as AgentJournalSubmission
  return () => replacements.retire(session, 'session-1', next)
}

it('fails a message whose agent keeps being replaced for one reason, instead of restarting it without end (#52673)', async () => {
  const pass = rig(Array(MAX_CHILD_REPLACEMENTS_PER_MESSAGE + 1).fill('permission-mode'))
  for (let replaced = 0; replaced < MAX_CHILD_REPLACEMENTS_PER_MESSAGE; replaced++) {
    expect(await pass()).toBeNull()
  }
  expect(await pass()).toMatchObject({
    startKey: 'tidy-up-prompt',
    cause: { failure: { kind: 'restartFailed' } }
  })
})

it('lets a message through changes that each need a new agent, and never counts a kept agent', async () => {
  const pass = rig([
    'signed-out',
    'account',
    null,
    'permission-mode',
    'tools',
    'permission-mode',
    'model',
    null,
    null,
    null
  ])
  for (let step = 0; step < 10; step++) {
    expect(await pass()).toBeNull()
  }
})
