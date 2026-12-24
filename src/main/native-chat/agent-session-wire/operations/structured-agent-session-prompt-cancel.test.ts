import { expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalPromptMutationInput } from '../../agent-session-journal/journal-store-contracts'
import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-cancel'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

const itemId = agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'ask' })
const card: AgentJournalRenderItem = {
  itemId,
  revision: 1,
  sequence: 1,
  observedAt: 1,
  turnScope: { kind: 'turn', turnItemId: 'turn-item' },
  body: {
    kind: 'question',
    question: 'Which branch?',
    options: [{ id: 'main', label: 'main' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

function cardCancel(route: { kind: 'stop' } | undefined) {
  const mutations: JournalPromptMutationInput[] = []
  const live = { activeTurn: { turnId: 't', item: { itemId: 'turn-item' } }, working: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Cancel's routes read only these fields; the rest of the context is never touched here.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    readWork: async (read: { kind: string }) => (read.kind === 'item' ? { current: true } : live),
    adapter: { routePromptCancel: route && (() => route) },
    journal: {
      reads: { item: async () => card },
      mutatePrompt: async (input: JournalPromptMutationInput) => {
        mutations.push(input)
        return { itemId, revision: 2, cursor: null }
      }
    }
  } as unknown as AgentSessionTurnContext
  return { ctx, mutations }
}

const dismissal = {
  resolution: { state: 'cancelled', resolvedBy: 'client', cancelCause: 'dismissed' },
  replacesProviderCancel: true
}

it("records a question card's Cancel over the cancellation its own Stop caused", async () => {
  const { ctx, mutations } = cardCancel({ kind: 'stop' })
  const stop = vi.fn(async () => ({
    outcome: { ok: true as const, value: { cancelled: true } },
    endsSession: false
  }))

  await cancelStructuredAgentSessionPrompt(
    ctx,
    { turnId: 't', prompt: { itemId, expectedRevision: 1 } },
    { stop, interrupt: vi.fn() }
  )

  expect(stop).toHaveBeenCalledOnce()
  expect(mutations).toMatchObject([dismissal])
})

it("records a card Cancel that interrupts the agent's turn as the person's dismissal", async () => {
  const { ctx, mutations } = cardCancel(undefined)
  const interrupt = async () => ({ ok: true as const, value: { cancelled: true } })

  await cancelStructuredAgentSessionPrompt(
    ctx,
    { turnId: 't', prompt: { itemId, expectedRevision: 1 } },
    { stop: vi.fn(), interrupt }
  )

  expect(mutations).toMatchObject([dismissal])
})

it('leaves the card to its provider when the interrupt ended nothing', async () => {
  const { ctx, mutations } = cardCancel(undefined)
  const interrupt = async () => ({ ok: true as const, value: { cancelled: false } })

  await cancelStructuredAgentSessionPrompt(
    ctx,
    { turnId: 't', prompt: { itemId, expectedRevision: 1 } },
    { stop: vi.fn(), interrupt }
  )

  expect(mutations).toEqual([])
})
