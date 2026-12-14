import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'

const differ = vi.hoisted(() => vi.fn((..._args: unknown[]) => false))

vi.mock('./structured-agent-session-input-readiness', () => ({
  structuredAgentSessionChildAcceptsInput: () => true
}))
vi.mock('../options/structured-agent-session-message-options', () => ({
  codexTurnOptionsDiffer: differ
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the provider here.
const record = { sessionId: 'chat', provider: 'codex' } as AgentSessionRecord
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these card fields.
const card = {
  options: { model: 'gpt-old' },
  optionsAgent: 'codex',
  targetSelection: { agent: 'codex', options: { model: 'gpt-picked' } }
} as unknown as QueuedMessageRow

function steer(picksApply: boolean) {
  return canSteerStructuredQueuedMessage(
    {
      record,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readiness is mocked.
      work: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readiness is mocked.
      child: {} as never,
      stopping: false,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the differ is mocked.
      adapter: {} as never,
      picksApply
    },
    card
  )
}

describe('canSteerStructuredQueuedMessage', () => {
  beforeEach(() => differ.mockClear())

  it("compares the card's pick when picks apply to the chat", () => {
    steer(true)
    expect(differ.mock.calls[0]?.[1]).toEqual({ model: 'gpt-picked' })
  })

  it("compares the card's own options when picks do not apply", () => {
    steer(false)
    expect(differ.mock.calls[0]?.[1]).toEqual({ model: 'gpt-old' })
  })
})
