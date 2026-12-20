import { expect, it, vi } from 'vitest'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-subscribers'
import type { StructuredAgentSessionTurnContext } from '../../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { subscribeTurnContextFeeds } from './structured-agent-session-turn-context-feeds'

it("gives turnReplied a reader of the replied turn's journal", async () => {
  const subscribers: StructuredAgentSessionTurnCompletionSubscriber[] = []
  const journalReads = vi.fn(async (_sessionId: string) => {
    throw new Error('journal read')
  })
  const turnReplied = vi.fn<NonNullable<StructuredAgentSessionTurnContext['turnReplied']>>()
  subscribeTurnContextFeeds(
    {
      subscribeTurnCompletions: (subscriber) => {
        subscribers.push(subscriber)
        return () => {}
      },
      journalReads
    },
    { turnReplied },
    async () => {}
  )
  const replied = subscribers.find(({ id }) => id === 'host-turn-replied')
  expect(replied?.includeHeld).toBe(true)
  replied?.emit({
    type: 'completion',
    completion: {
      scope: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w1',
        workspaceKind: 'folder'
      },
      sessionId: 's1',
      turnId: 'turn-1',
      outcome: 'success',
      completedAt: 1
    }
  })
  const readItems = turnReplied.mock.lastCall?.[2]
  if (!readItems) {
    throw new Error('expected turnReplied to get a reader')
  }
  expect(turnReplied).toHaveBeenCalledWith('s1', 'turn-1', readItems, {
    outcome: 'success',
    awaitingUser: undefined
  })
  await expect(readItems(null)).rejects.toThrow('journal read')
  expect(journalReads).toHaveBeenCalledWith('s1')
})

it('unsubscribes both completion feeds when cleanup runs', () => {
  const unsubscribes: ReturnType<typeof vi.fn>[] = []
  const stop = subscribeTurnContextFeeds(
    {
      subscribeTurnCompletions: () => {
        const unsubscribe = vi.fn()
        unsubscribes.push(unsubscribe)
        return unsubscribe
      },
      journalReads: async () => {
        throw new Error('unused')
      }
    },
    { turnReplied: () => {}, turnEnded: () => {} },
    async () => {}
  )
  stop()
  expect(unsubscribes).toHaveLength(2)
  for (const unsubscribe of unsubscribes) {
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  }
})
