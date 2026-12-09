import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import {
  ConnectorReplyRecovery,
  type ReplyRecoveryChat
} from './external-conversation-reply-recovery'

const SESSION_ID = 'session-1'

const UNFILLED_ROW: JournalConnectorReplyRow = {
  account: 'acct-1',
  deliveryId: 'del-1',
  conversation: { source: 'slack', externalId: 'C1:1.0' },
  sessionId: SESSION_ID,
  epoch: 'e1',
  messageId: 'msg-1',
  queued: false
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createJournal(rows: readonly JournalConnectorReplyRow[]): ConnectorReplyCutJournal {
  return {
    read: async () => [...rows],
    readOwed: async () => [],
    fillOutcomes: async () => true,
    sent: async () => {},
    cut: async () => true,
    recut: async () => true,
    releaseClaim: async () => true,
    holdForRetry: async () => true
  }
}

function createChat(options: {
  conversation?: () => Promise<unknown>
  onObserve: () => () => void
}): ReplyRecoveryChat {
  return {
    conversation: options.conversation ?? (async () => undefined),
    observeJournalPublications: () => options.onObserve(),
    journalReads: async () => ({
      operationWindow: async () => ({
        snapshot: {
          sessionId: SESSION_ID,
          cursor: { epoch: 'e1', sequence: 1 },
          items: [],
          submissions: []
        },
        complete: true
      }),
      canonicalItemIds: async (ids) => ids.map((itemId) => ({ itemId, canonicalItemId: itemId }))
    })
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('ConnectorReplyRecovery dispose lifecycle', () => {
  it('does not leak watches or call filled when disposed mid-settle', async () => {
    const gate = createDeferred()
    const filled = vi.fn()
    let activeWatches = 0
    const chat = createChat({
      conversation: () => gate.promise,
      onObserve: () => {
        activeWatches += 1
        return () => {
          activeWatches -= 1
        }
      }
    })
    const journal = createJournal([UNFILLED_ROW])
    const recovery = new ConnectorReplyRecovery({
      journal: () => journal,
      chat: () => chat,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'claude',
      fillTurn: async () => ({ covered: new Set(), paused: false }),
      filled,
      continuationsSettled: Promise.resolve()
    })

    const booting = recovery.boot()
    await flushMicrotasks()

    recovery.dispose()
    gate.resolve()
    await booting

    expect(activeWatches).toBe(0)
    expect(filled).not.toHaveBeenCalled()
  })

  it('watches the replacement host after dispose and boot mid-settle', async () => {
    const oldGate = createDeferred()
    let oldHostWatches = 0
    let newHostWatches = 0
    const oldChat = createChat({
      conversation: () => oldGate.promise,
      onObserve: () => {
        oldHostWatches += 1
        return () => {
          oldHostWatches -= 1
        }
      }
    })
    const newChat = createChat({
      onObserve: () => {
        newHostWatches += 1
        return () => {
          newHostWatches -= 1
        }
      }
    })
    let currentChat = oldChat
    const journal = createJournal([UNFILLED_ROW])
    const recovery = new ConnectorReplyRecovery({
      journal: () => journal,
      chat: () => currentChat,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'claude',
      fillTurn: async () => ({ covered: new Set(), paused: false }),
      filled: () => {},
      continuationsSettled: Promise.resolve()
    })

    const firstBoot = recovery.boot()
    await flushMicrotasks()

    currentChat = newChat
    recovery.dispose()
    const secondBoot = recovery.boot()
    oldGate.resolve()
    await Promise.all([firstBoot, secondBoot])

    expect(oldHostWatches).toBe(0)
    expect(newHostWatches).toBe(1)
  })
})
