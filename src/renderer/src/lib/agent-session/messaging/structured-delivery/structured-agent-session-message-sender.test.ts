import { chatSendTimers } from '../structured-agent-session-pending-sends'
import type { ChatTimerRecord, TimerStore } from './delayed-chat-storage'
import { projectStructuredAgentSessionMessages } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  deferredCalls,
  submission,
  okSubmission,
  refusedSend,
  flush,
  send,
  sendCalls,
  phases
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender.test-fixture'

import { restoreChatTimers, scheduleChatSend } from './delayed-chat-sends'
import {
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  runtimes
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import { returnStructuredAgentSessionSendIfLost } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-lost-send-return'
import { registerStructuredAgentSessionLostSendReturn } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-dispatch'
import {
  reserveStructuredAgentSessionSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  settleStructuredAgentSessionSendsFromJournal,
  stopStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import {
  getStructuredAgentSessionPendingSends,
  getStructuredAgentSessionSendNotice,
  holdStructuredAgentSessionSends,
  structuredAgentSessionSendOut,
  subscribeToStructuredAgentSessionPendingSends
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { deleteQueuedMessageCard } from '@/components/native-chat/queue/structured-agent-session-sending-queued-cards'
import { structuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store/index'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'

function armTimer(store: TimerStore, text: string, ms = 15000) {
  return scheduleChatSend(
    { sessionId: SESSION, target, text, delayed: { epoch: 'original', agent: 'codex' } },
    ms,
    store
  )
}

function timerStore(): TimerStore {
  const values = new Map<string, ChatTimerRecord>()
  return {
    load: async () => [...values.values()],
    replace: async (before, next) => {
      const id = before?.id ?? next!.id
      if (values.get(id)?.revision !== before?.revision) {
        return false
      }
      if (next) {
        values.set(id, structuredClone(next))
      } else {
        values.delete(id)
      }
      return true
    }
  }
}

describe('structured agent session message sender', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
  })

  it.each(['stop', 'detach', 'cancel'] as const)(
    'honors %s while a timer claim is being written',
    async (action) => {
      deferredCalls()
      const store = timerStore()
      const row = await armTimer(store, 'review', 15000)
      const gate = Promise.withResolvers<void>()
      const replace = store.replace
      store.replace = async (before, next) => {
        if (next?.state === 'sending') {
          await gate.promise
        }
        return replace(before, next)
      }
      const delivery = row!.sendNow()
      const cancellation = action === 'cancel' ? row!.cancel() : undefined
      if (action === 'stop') {
        stopStructuredAgentSessionSends(SESSION)
      } else if (action === 'detach') {
        row!.detach()
      }
      gate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(phases()).toEqual([])
      await delivery
      if (cancellation) {
        expect(await cancellation).toBe(true)
        expect(await store.load()).toEqual([])
        expect(chatSendTimers(SESSION)).toEqual([])
        return
      }
      expect(await store.load()).toMatchObject([{ state: 'held', text: 'review' }])
      if (action === 'detach') {
        expect(chatSendTimers(SESSION)).toEqual([])
        await restoreChatTimers(SESSION, target, store)
      }
      expect(await chatSendTimers(SESSION)[0].save('retry', 5000)).toBe(true)
    }
  )

  it('never sends after Stop when saving the pause fails, including on restore', async () => {
    deferredCalls()
    const store = timerStore()
    await armTimer(store, 'stopped', 1000)
    const replace = store.replace
    store.replace = async (before, next) => {
      if (next?.state === 'held') {
        throw new Error('pause failed')
      }
      return replace(before, next)
    }
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    expect(chatSendTimers(SESSION)[0].state).toBe('held')
    await vi.advanceTimersByTimeAsync(1500)
    expect(phases()).toEqual([])
    chatSendTimers(SESSION)[0].detach()
    store.replace = replace
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0].state).toBe('held')
    expect(await chatSendTimers(SESSION)[0].save('rescheduled', 1000)).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(phases()).toEqual(['rescheduled:sending'])
  })

  it('does not resurrect an aborted insert when cleanup fails', async () => {
    deferredCalls()
    const store = timerStore()
    const replace = store.replace
    store.replace = async (before, next) => {
      if (!next) {
        throw new Error('rollback failed')
      }
      const saved = await replace(before, next)
      if (!before) {
        stopStructuredAgentSessionSends(SESSION)
      }
      return saved
    }
    await expect(armTimer(store, 'withdrawn', 1000)).rejects.toThrow('rollback failed')
    await restoreChatTimers(SESSION, target, store)
    await vi.advanceTimersByTimeAsync(1500)
    expect(phases()).toEqual([])
    store.replace = replace
    await restoreChatTimers(SESSION, target, store)
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('keeps a recorded message inspectable without replay after failed storage cleanup', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const row = await armTimer(store, 'recorded', 15000)
    const replace = store.replace
    store.replace = async (before, next) => {
      if (!next) {
        throw new Error('transaction aborted')
      }
      return replace(before, next)
    }
    const delivery = row!.sendNow()
    await vi.advanceTimersByTimeAsync(0)
    const id = getStructuredAgentSessionPendingSends(SESSION)[0].clientMessageId
    calls[0].resolve(okSubmission(id, 'accepted'))
    await delivery
    expect(chatSendTimers(SESSION)).toMatchObject([{ state: 'unknown', text: 'recorded' }])
    await chatSendTimers(SESSION)[0].sendNow()
    expect(phases()).toEqual([])
    store.replace = replace
    await chatSendTimers(SESSION)[0].cancel()
    expect(await store.load()).toEqual([])
  })

  it('resumes an abandoned editor only for the revision it paused, unless Stop intervened', async () => {
    const store = timerStore()
    const original = await armTimer(store, 'original', 15000)
    const editor = new AbortController()
    const opening = original!.pause(editor.signal)
    editor.abort()
    await opening
    await flush()
    const [resumed] = chatSendTimers(SESSION)
    expect(resumed).toMatchObject({ state: 'armed', text: 'original', dueAt: original!.dueAt })
    const reopened = new AbortController()
    await resumed.pause(reopened.signal)
    stopStructuredAgentSessionSends(SESSION)
    reopened.abort()
    await flush()
    expect(await store.load()).toMatchObject([{ state: 'held', text: 'original' }])
  })

  it('restores a rescheduled draft once, without reviving its previous text or deadline', async () => {
    deferredCalls()
    const store = timerStore()
    const original = await armTimer(store, 'old', 15000)
    expect(await original!.pause()).toBe(true)
    await vi.advanceTimersByTimeAsync(16000)
    expect(phases()).toEqual([])
    expect(await chatSendTimers(SESSION)[0].save('edited', 5000)).toBe(true)
    chatSendTimers(SESSION)[0].detach()
    await restoreChatTimers(SESSION, target, store)
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)).toMatchObject([{ state: 'armed', text: 'edited' }])
    await original!.sendNow()
    expect(phases()).toEqual([])
    await vi.advanceTimersByTimeAsync(5000)
    await flush()
    expect(await store.load()).toMatchObject([{ state: 'sending', text: 'edited' }])
    expect(phases()).toEqual(['edited:sending'])
  })

  it('restores prepared attachment paths and leaves a claimed send alone after a restart', async () => {
    deferredCalls()
    const store = timerStore()
    const input = {
      sessionId: SESSION,
      target,
      text: 'see image',
      delayed: { epoch: 'original', agent: 'codex' },
      prepareAttachments: async () => ({
        text: 'see image',
        attachments: [{ path: '/uploaded/image.png', previewUri: 'preview' }]
      })
    }
    const timer = await scheduleChatSend(input, 1000, store)
    timer!.detach()
    await restoreChatTimers(SESSION, target, store)
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    const first = getStructuredAgentSessionPendingSends(SESSION)
    expect(first[0].body.blocks).toContainEqual(
      expect.objectContaining({ type: 'image-ref', path: '/uploaded/image.png' })
    )
    chatSendTimers(SESSION)[0].detach()
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0].state).toBe('unknown')
    await vi.advanceTimersByTimeAsync(1000)
    expect(phases()).toEqual(['see image:sending'])
  })

  it('cannot arm a delayed draft after Stop while its attachments are still being prepared', async () => {
    const store = timerStore()
    const { promise, resolve } = Promise.withResolvers<{ text: string }>()
    const pending = scheduleChatSend(
      {
        sessionId: SESSION,
        target,
        text: 'old',
        delayed: { epoch: 'original', agent: 'codex' },
        prepareAttachments: () => promise
      },
      1000,
      store
    )
    stopStructuredAgentSessionSends(SESSION)
    resolve({ text: 'prepared' })
    await pending
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('holds a missed deadline after restart and never restores a cancelled draft', async () => {
    const store = timerStore()
    const row = await armTimer(store, 'missed', 1000)
    row!.detach()
    await vi.advanceTimersByTimeAsync(2000)
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0]).toMatchObject({ text: 'missed', state: 'held' })
    expect(phases()).toEqual([])
    await chatSendTimers(SESSION)[0].cancel()
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('does not deliver twice when Send now races the deadline or send a cancelled draft', async () => {
    deferredCalls()
    const input = { sessionId: SESSION, target, delayed: { epoch: 'original', agent: 'codex' } }
    const store = timerStore()
    const first = await scheduleChatSend({ ...input, text: 'first' }, 15000, store)
    const second = await scheduleChatSend({ ...input, text: 'second' }, 15000, store)
    expect(first).not.toBeNull()
    await second!.cancel()
    await scheduleChatSend({ ...input, text: 'due' }, 15000, store)
    send('now')
    expect(phases()).toEqual(['now:sending'])
    first!.sendNow()
    await vi.advanceTimersByTimeAsync(15000)
    first!.sendNow()
    expect(phases()).toEqual(['now:sending', 'first:sending', 'due:sending'])
    expect(getStructuredAgentSessionPendingSends(SESSION)[2]).toMatchObject({
      delivery: 'queue-if-active',
      delayed: { epoch: 'original', agent: 'codex' }
    })
  })

  it('keeps a timer for review if a previous send blocks dispatch across sleep', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const row = await armTimer(store, 'expired', 1000)
    const earlier = send('earlier')
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(phases()).toEqual(['earlier:sending', 'expired:sending'])
    vi.setSystemTime(Date.now() + 61000)
    calls[0].resolve(okSubmission(earlier.clientMessageId, 'accepted'))
    await earlier.outcome
    await vi.advanceTimersByTimeAsync(0)
    expect(await store.load()).toMatchObject([{ id: row!.id, state: 'held', text: 'expired' }])
    expect(phases()).toEqual([])
  })

  it('chains a second send behind an in-flight send in FIFO order without fake upload state, and refuses during a hold', async () => {
    const calls = deferredCalls()
    const a = send('a')
    const b = send('b')
    await flush()
    expect(phases()).toEqual(['a:sending', 'b:sending'])
    expect(calls).toHaveLength(1)
    // A plain chained send must not carry uploadState or render an upload-waiting notice.
    const pendingB = getStructuredAgentSessionPendingSends(SESSION).find(
      (entry) => entry.clientMessageId === b.clientMessageId
    )
    expect(pendingB?.uploadState).toBeUndefined()
    const notices = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    })
    expect(notices.get(agentJournalSubmissionKey(b.clientMessageId))).toEqual({ sending: true })

    calls[0].resolve(okSubmission(a.clientMessageId, 'accepted'))
    expect(await a.outcome).toBe('recorded')
    await flush()
    expect(phases()).toEqual(['b:sending'])
    expect(calls).toHaveLength(2)
    expect(mocks.call.mock.calls[1][2]).toMatchObject({
      envelope: { sessionId: SESSION, expectedRuntimeFence: 4 },
      body: { blocks: [{ type: 'text', text: 'b' }] }
    })
    calls[1].resolve(okSubmission(b.clientMessageId, 'accepted'))
    expect(await b.outcome).toBe('recorded')

    // Real session holds (such as /clear) still refuse sends until released.
    const releaseHold = holdStructuredAgentSessionSends(SESSION)
    expect(
      sendStructuredAgentSessionMessage({ sessionId: SESSION, target, text: 'held' })
    ).toBeNull()
    releaseHold()
    const c = send('c')
    await flush()
    expect(calls).toHaveLength(3)
    calls[2].resolve(okSubmission(c.clientMessageId, 'accepted'))
    expect(await c.outcome).toBe('recorded')
  })

  it('serializes concurrent staged launch reservations in reservation order even when the second finishes preparing first', async () => {
    const calls = deferredCalls()
    const first = reserveStructuredAgentSessionSend({ sessionId: SESSION, text: 'first launch' })
    const second = reserveStructuredAgentSessionSend({ sessionId: SESSION, text: 'second launch' })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()

    // Second caller finishes preparing and calls send() before first caller.
    expect(second!.send(target)).not.toBeNull()
    await flush()
    expect(calls).toHaveLength(0)

    // First caller now dispatches immediately and arrives at the host first.
    expect(first!.send(target)).not.toBeNull()
    await flush()
    expect(calls).toHaveLength(1)
    expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'first launch' }] }
    })

    calls[0]!.resolve(okSubmission(first!.clientMessageId, 'accepted'))
    expect(await first!.outcome).toBe('recorded')
    await flush()
    expect(calls).toHaveLength(2)
    expect(mocks.call.mock.calls[1]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'second launch' }] }
    })
    calls[1]!.resolve(okSubmission(second!.clientMessageId, 'accepted'))
    expect(await second!.outcome).toBe('recorded')
  })

  it('settles from the journal before the reply, and ignores the late reply', async () => {
    const calls = deferredCalls()
    const a = send('a')
    await flush()
    settleStructuredAgentSessionSendsFromJournal(SESSION, [], [a.clientMessageId])
    expect(await a.outcome).toBe('recorded')
    send('b')
    await flush()
    calls[0].reject(new Error('timeout'))
    await flush()
    expect(phases()).toEqual(['b:sending'])
    expect(calls).toHaveLength(2)
  })

  it('keeps a recorded queued send across journal cursor reads until a newer queue list answers for it', async () => {
    const unsubscribe = subscribeToStructuredAgentSessionPendingSends(SESSION, () => {})
    const owner = getStructuredAgentSessionReadOwner(SESSION, target)
    const releaseOwner = owner.retain()
    try {
      owner.publishCreated({
        sessionId: SESSION,
        epoch: 'e',
        direction: 'tail',
        items: [],
        removedItemIds: [],
        submissions: [],
        window: { oldest: null, newest: null, nextCursor: { epoch: 'e', sequence: 4 } },
        hasOlder: false,
        hasNewer: false,
        queuedMessages: []
      })
      const listAtReply = owner.getSnapshot().state.queuedMessages
      expect(listAtReply).toEqual([])
      const calls = deferredCalls()
      const queued = send('queued answer', { delivery: 'queue-if-active' })
      await flush()
      calls[0]!.resolve({
        ok: true,
        replayed: false,
        fence: 4,
        cursor: { epoch: 'e', sequence: 4 },
        value: {
          clientMessageId: queued.clientMessageId,
          queued: { messageId: queued.clientMessageId, position: 1, state: 'waiting' }
        }
      })
      expect(await queued.settlement).toEqual({ outcome: 'recorded', disposition: 'queued' })

      // Queuing does not advance the journal, so a read at or past the reply cursor must not evict the local card before queuedMessages arrives.
      const read = { epoch: 'e', sequence: 5 }
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], read, listAtReply)
      expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
        {
          clientMessageId: queued.clientMessageId,
          phase: 'recorded',
          recordedDisposition: 'queued'
        }
      ])

      // Once the host publishes the queued card, the local echo clears.
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [queued.clientMessageId], read)
      expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])

      // A card removed elsewhere before this window saw it must not leave its echo behind.
      const removed = send('removed elsewhere', { delivery: 'queue-if-active' })
      await flush()
      calls[1]!.resolve({
        ok: true,
        replayed: false,
        fence: 4,
        cursor: read,
        value: {
          clientMessageId: removed.clientMessageId,
          queued: { messageId: removed.clientMessageId, position: 1, state: 'waiting' }
        }
      })
      await removed.settlement
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], read, listAtReply)
      expect(phases()).toEqual(['removed elsewhere:recorded'])
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], read, [])
      expect(phases()).toEqual([])

      // A replayed queued reply whose card was already withdrawn must not linger as a ghost card.
      const withdrawn = send('withdrawn replay', { delivery: 'queue-if-active' })
      await flush()
      calls[2]!.resolve({
        ok: true,
        replayed: true,
        fence: 4,
        cursor: { epoch: 'e', sequence: 5 },
        value: {
          clientMessageId: withdrawn.clientMessageId,
          queued: { messageId: withdrawn.clientMessageId, position: 0, state: 'withdrawn' }
        }
      })
      expect(await withdrawn.settlement).toEqual({ outcome: 'recorded', disposition: 'queued' })
      expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])

      // Deleting a recorded queued send before queuedMessages arrives clears the local echo once confirmed.
      const deleted = send('delete before list', { delivery: 'queue-if-active' })
      await flush()
      calls[3]!.resolve({
        ok: true,
        replayed: false,
        fence: 4,
        cursor: { epoch: 'e', sequence: 5 },
        value: {
          clientMessageId: deleted.clientMessageId,
          queued: { messageId: deleted.clientMessageId, position: 1, state: 'waiting' }
        }
      })
      expect(await deleted.settlement).toEqual({ outcome: 'recorded', disposition: 'queued' })
      await deleteQueuedMessageCard({
        sessionId: SESSION,
        messageId: deleted.clientMessageId,
        cards: [],
        queuedMessages: [],
        isCurrent: () => true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a generic mutate cannot return the delete result this caller asks for.
        mutate: async () => ({ deleted: true, messageId: deleted.clientMessageId }) as never
      })
      expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])
    } finally {
      releaseOwner()
      unsubscribe()
    }
  })

  it('retains an ordinary bubble when its request threw, and never sends it again', async () => {
    mocks.call.mockRejectedValue(new Error('connection closed'))
    const a = send('a')
    expect(await a.outcome).toBe('unconfirmed')
    expect(phases()).toEqual(['a:unconfirmed'])
    expect(mocks.handBack).not.toHaveBeenCalled()
    expect(getStructuredAgentSessionSendNotice(SESSION)).toBeNull()
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS * 2)
    expect(sendCalls()).toBe(1)
  })

  it('gives back only what its paired host closed as never taken, asking again once back in contact', async () => {
    registerStructuredAgentSessionLostSendReturn(returnStructuredAgentSessionSendIfLost)
    const environmentId = 'paired-1'
    const setContact = (reachable: boolean, hostContactEpoch: number): void => {
      const { status, ...entry } = connectedRuntimeStatus('runtime-1', 1)
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map([
          [environmentId, { ...entry, hostContactEpoch, status: reachable ? status : null }]
        ])
      })
    }
    setContact(true, 0)
    const lostIds: string[] = []
    const asked: string[] = []
    let answering = false
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.sendRecorded' && params.closeIfAbsent) {
        asked.push(params.clientMessageId)
        if (answering) {
          return lostIds.includes(params.clientMessageId)
            ? { recorded: false, neverAdmitted: true }
            : { recorded: false }
        }
      }
      throw new Error('Remote Orca runtime closed the connection')
    })
    const paired = { target: { kind: 'environment', environmentId } } as const
    const first = send('first lost', paired)
    const unproven = send('unproven', paired)
    const second = send('second lost', paired)
    const kept = send('kept', { ...paired, callerKeepsText: true })
    lostIds.push(first.clientMessageId, second.clientMessageId, kept.clientMessageId)
    expect(await kept.outcome).toBe('unconfirmed')
    setContact(false, 0)
    await flush()
    expect(new Set(asked)).toEqual(new Set([first.clientMessageId]))
    expect(mocks.handBack).not.toHaveBeenCalled()

    asked.length = 0
    answering = true
    setContact(true, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toEqual([first.clientMessageId, unproven.clientMessageId, second.clientMessageId])
    expect(mocks.handBack.mock.calls.map((call) => call[1])).toEqual([
      first.clientMessageId,
      second.clientMessageId
    ])
    expect(phases()).toEqual(['unproven:unconfirmed', 'kept:unconfirmed'])
    expect(getStructuredAgentSessionSendNotice(SESSION)).toContain('Your message was not sent.')

    setContact(false, 1)
    setContact(true, 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(3)
    expect(sendCalls()).toBe(4)
  })

  it('gives back a message that never went out by the deadline, without sending it', async () => {
    const hang = new Promise(() => {})
    // Reading the fence hangs (an unreachable host): nothing was ever sent.
    mocks.call.mockImplementation((_target, method: string) =>
      method === 'agentSession.history' ? hang : Promise.resolve(refusedSend)
    )
    const { resetStructuredAgentSessionSendsForTests: reset } =
      await import('./structured-agent-session-message-sender')
    reset()
    const a = send('a')
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(await a.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(mocks.call.mock.calls.some((call) => call[1] === 'agentSession.send')).toBe(false)
  })

  it('gives back silently, and never sends, one a Stop finds still being readied', async () => {
    deferredCalls()
    mocks.compatible.mockImplementationOnce(() => new Promise<void>(() => {}))
    const a = send('a', { target: { kind: 'environment', environmentId: 'env-1' } })
    await flush()
    stopStructuredAgentSessionSends(SESSION)
    expect(await a.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(getStructuredAgentSessionSendNotice(SESSION)).toBeNull()
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(sendCalls()).toBe(0)
  })

  it('lets a send on its way when Stop was pressed settle from its answer, never a resend', async () => {
    const calls = deferredCalls()
    const a = send('a')
    await flush()
    stopStructuredAgentSessionSends(SESSION)
    expect(structuredAgentSessionSendOut(SESSION)).toBe(true)
    calls[0].reject(new Error('timeout'))
    expect(await a.outcome).toBe('unconfirmed')
    expect(getStructuredAgentSessionSendNotice(SESSION)).toBeNull()
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS * 2)
    expect(sendCalls()).toBe(1)
  })
})

// Unknown sends must release the chat at their deadline rather than waiting indefinitely for a decision.
describe('a send whose fate is unknown never freezes the chat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
  })

  it.each(['journal', 'reply'] as const)(
    'ends its operation once and reconciles a late exact %s',
    async (from) => {
      const calls = deferredCalls()
      const a = send('complete original $review', {
        attachments: [
          { path: '/remote/a.png', previewUri: 'blob:original', connectionId: 'ssh-1' }
        ],
        options: { model: 'gpt-5.6-sol', effort: 'high' },
        skills: [{ name: 'review', path: '/skills/review/SKILL.md' }]
      })
      const completed = vi.fn()
      void a.outcome.then(completed)
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
      expect(await a.outcome).toBe('unconfirmed')
      expect(runtimes.has(a.clientMessageId)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      expect(structuredAgentSessionSendOut(SESSION)).toBe(false)
      const pending = getStructuredAgentSessionPendingSends(SESSION)
      expect(pending[0]).toMatchObject({
        phase: 'unconfirmed',
        options: { effort: 'high' },
        previewUris: ['blob:original'],
        imageConnectionIds: ['ssh-1']
      })
      const messages = projectStructuredAgentSessionMessages([], pending, [])
      expect(messages[0]?.deliveryState).toBe('unknown')
      expect(pending[0].body.skills).toEqual([{ name: 'review', path: '/skills/review/SKILL.md' }])
      expect(pending[0].body.blocks).toContainEqual({
        type: 'text',
        text: 'complete original $review'
      })
      expect(
        structuredAgentSessionDeliveryNotices({
          pending,
          submissions: [],
          agentName: 'Codex',
          startFailures: []
        }).size
      ).toBe(0)
      await getStructuredAgentSessionReadOwner(SESSION, target).admit(
        'close-or-rewind',
        () => true,
        (attempt) => expect(attempt.busy()).toBe(false)
      )
      const b = send('newer input')
      await flush()
      settleStructuredAgentSessionSendsFromJournal(
        SESSION,
        [
          submission('other', 'accepted'),
          submission(a.clientMessageId, 'unknown', { reason: 'durable_send_submission_missing' })
        ],
        []
      )
      expect(phases()).toEqual(['complete original $review:unconfirmed', 'newer input:sending'])
      if (from === 'journal') {
        settleStructuredAgentSessionSendsFromJournal(
          SESSION,
          [submission(a.clientMessageId, 'accepted')],
          []
        )
        calls[0].reject(new Error('late transport failure'))
      } else {
        calls[0].resolve(okSubmission(a.clientMessageId, 'accepted'))
      }
      await flush()
      expect(phases()).toEqual(['newer input:sending'])
      expect(completed).toHaveBeenCalledExactlyOnceWith('unconfirmed')
      expect(mocks.handBack).not.toHaveBeenCalled()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBeNull()
      calls[1].resolve(okSubmission(b.clientMessageId, 'accepted'))
      expect(await b.outcome).toBe('recorded')
      expect(sendCalls()).toBe(2)
    }
  )

  it('dispatches plain-text and ready follow-ups immediately while an earlier upload is in flight, and never blocks on upload failure', async () => {
    const calls = deferredCalls()
    const uploads: { finish: () => void; fail: () => void }[] = []
    const prepareAttachments = <T extends { text: string }>(input: T) =>
      new Promise<T>((resolve, reject) => {
        uploads.push({
          finish: () => resolve({ ...input, text: `${input.text}:uploaded` }),
          fail: () => reject(new Error('link dropped'))
        })
      })

    const first = send('first', { prepareAttachments })
    expect(structuredAgentSessionSendOut(SESSION)).toBe(false)
    await flush()
    const uploadingNotice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(first.clientMessageId))
    expect(uploadingNotice).toMatchObject({
      sending: true,
      waiting: true,
      text: 'Waiting for upload to finish…'
    })
    expect(uploadingNotice?.onDismiss).toBeTypeOf('function')
    expect(sendCalls()).toBe(0)

    // Plain-text follow-up dispatches immediately without waiting for first's upload.
    const second = send('second')
    await flush()
    expect(sendCalls()).toBe(1)
    expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'second' }] }
    })
    calls[0]!.resolve(okSubmission(second.clientMessageId, 'accepted'))
    expect(await second.outcome).toBe('recorded')

    // Another message whose own upload finishes quickly also bypasses first.
    const third = send('third', { prepareAttachments })
    uploads[1]!.finish()
    await flush()
    expect(sendCalls()).toBe(2)
    expect(mocks.call.mock.calls[1]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'third:uploaded' }] }
    })
    calls[1]!.resolve(okSubmission(third.clientMessageId, 'accepted'))
    expect(await third.outcome).toBe('recorded')

    // First fails: offers Retry + Dismiss and never blocks subsequent sends.
    uploads[0]!.fail()
    await flush()
    const failedNotice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(first.clientMessageId))
    expect(failedNotice).toMatchObject({ sending: true, text: 'Upload failed' })
    expect(failedNotice?.onRetry).toBeTypeOf('function')
    expect(failedNotice?.onDismiss).toBeTypeOf('function')

    const ordinary = send('ordinary')
    await flush()
    expect(sendCalls()).toBe(3)

    // Retrying first while ordinary's RPC is in flight chains cleanly behind ordinary.
    failedNotice!.onRetry!()
    uploads[2]!.finish()
    await flush()
    expect(sendCalls()).toBe(3)
    calls[2]!.resolve(okSubmission(ordinary.clientMessageId, 'accepted'))
    expect(await ordinary.outcome).toBe('recorded')
    await flush()
    expect(sendCalls()).toBe(4)
    expect(mocks.call.mock.calls[3]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'first:uploaded' }] }
    })
    calls[3]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
    expect(await first.outcome).toBe('recorded')
  })
})
