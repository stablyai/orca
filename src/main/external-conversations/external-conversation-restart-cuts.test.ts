import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionRestartCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import type { LinkedConversation } from './external-conversation-links'
import {
  heldTurnEnds,
  restartCutTurnEnds,
  type RestartCutTurnEndsDeps
} from './external-conversation-restart-cuts'

// Only a turn the last run cut, that this start did not continue, and that its conversation heard
// ends; never a live one, and never a turn of this start (its id fences the end).
const STARTED_AT = 1_800_000_000_000
const CUT: StructuredAgentSessionRestartCut = { cause: 'quit', turnId: 'turn-1' }
const linked: LinkedConversation = {
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  link: {
    source: 'slack',
    externalId: 'C1:111.222',
    sessionId: 'chat-1',
    agent: 'claude',
    paneKey: 'pane-1',
    createdAt: 1,
    bot: { kind: 'bot', botId: 'bot-1' }
  }
}
const delivered: AgentJournalRenderItem = {
  itemId: 'm-1',
  sequence: 1,
  revision: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [],
    origin: 'connector',
    connectorConversation: { source: 'slack', externalId: 'C1:111.222' }
  }
}

function ends(overrides: Partial<RestartCutTurnEndsDeps> = {}) {
  return restartCutTurnEnds({
    cutByLastRun: new Set(['chat-1']),
    linksFor: (sessionId) => (sessionId === 'chat-1' ? [linked] : []),
    open: async () => null,
    offeredCuts: async () => new Map(),
    cutOf: async () => CUT,
    openerOf: async () => delivered,
    startedAt: STARTED_AT,
    now: () => STARTED_AT + 5_000,
    ...overrides
  })
}

describe('restartCutTurnEnds', () => {
  it.each([true, false])(
    'waits for automatic recovery before ending a linked turn (continued %s)',
    async (continued) => {
      const retry = Promise.withResolvers<boolean>()
      const ended: string[] = []
      expect(
        await ends({
          startRetryResult: () => retry.promise,
          onDismissed: (listen) => listen([{ sessionId: 'chat-1', cut: CUT }]),
          onDeferredEnd: (event) => ended.push(event.stopReason ?? '')
        })
      ).toEqual([])
      expect(ended).toEqual([])
      retry.resolve(continued)
      await new Promise((resolve) => setImmediate(resolve))
      expect(ended).toEqual(continued ? [] : ['interruption'])
    }
  )

  it('ends a linked chat the restart cut and nothing continued, once, as interrupted', async () => {
    expect(await ends()).toEqual([
      {
        kind: 'turn-ended',
        conversation: { source: 'slack', externalId: 'C1:111.222' },
        worktreeId: 'wt-1',
        paneKey: 'pane-1',
        turnId: STARTED_AT,
        stopReason: 'interruption',
        at: STARTED_AT + 5_000
      }
    ])
  })

  it('ends nothing whose agent may still be running, or whose turn its conversation never heard', async () => {
    expect(await ends({ cutOf: async () => ({ ...CUT, exitUnproven: true }) })).toEqual([])
    expect(await ends({ openerOf: async () => undefined })).toEqual([])
  })
})

describe('heldTurnEnds', () => {
  const makeEvent = (turnId: number) => ({
    kind: 'turn-ended' as const,
    conversation: { source: 'slack' as const, externalId: 'C1:111.222' },
    worktreeId: 'wt-1',
    paneKey: 'pane-1',
    turnId,
    stopReason: 'interruption' as const,
    at: STARTED_AT + turnId
  })

  it('keeps undelivered events in order when flush runs unwatched or watch drops mid-flush', () => {
    let watching = false
    const deliveredIds: number[] = []
    const seam = {
      tellTurnEnd: (event: { turnId: number }) => {
        if (!watching) {
          return false
        }
        deliveredIds.push(event.turnId)
        if (event.turnId === 1) {
          watching = false
        }
        return true
      }
    }
    const queue = heldTurnEnds(() => seam)
    queue.tell(makeEvent(1))
    queue.tell(makeEvent(2))
    queue.tell(makeEvent(3))

    queue.flush()
    expect(deliveredIds).toEqual([])

    watching = true
    queue.flush()
    expect(deliveredIds).toEqual([1])

    watching = true
    queue.flush()
    expect(deliveredIds).toEqual([1, 2, 3])
  })

  it('retains held events when flush runs before seam is available', () => {
    let seam: { tellTurnEnd: (event: { turnId: number }) => boolean } | null = null
    const deliveredIds: number[] = []
    const queue = heldTurnEnds(() => seam)
    queue.tell(makeEvent(10))

    queue.flush()
    expect(deliveredIds).toEqual([])

    seam = {
      tellTurnEnd: (event) => {
        deliveredIds.push(event.turnId)
        return true
      }
    }
    queue.flush()
    expect(deliveredIds).toEqual([10])
  })
})
