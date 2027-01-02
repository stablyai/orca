import { projectStructuredAgentSessionMessages } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  awayBridge,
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
  phases,
  backendUnavailable,
  claudeNotices,
  withLocalBackendWindow,
  handBackIds,
  resetLocalCase,
  mockLocalBackend,
  deferredSendWithCheck
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender.test-fixture'

import {
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  runtimes
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import { returnStructuredAgentSessionSendIfLost } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-lost-send-return'
import { registerStructuredAgentSessionLostSendReturn } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-dispatch'
import type * as StructuredMessageHandBack from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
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
import {
  noteStructuredAgentSessionFence,
  resetStructuredAgentSessionFencesForTests
} from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { deleteQueuedMessageCard } from '@/components/native-chat/queue/structured-agent-session-sending-queued-cards'
import { structuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store/index'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

const { handBackStructuredAgentSessionMessage: realHandBack } = await vi.importActual<
  typeof StructuredMessageHandBack
>('./structured-agent-session-message-hand-back')

describe('structured agent session message sender', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(async () => {
    awayBridge.setSince(null)
    await vi.advanceTimersByTimeAsync(2_000)
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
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
    expect(handBackIds()).toEqual([first.clientMessageId, second.clientMessageId])
    expect(phases()).toEqual(['unproven:unconfirmed', 'kept:unconfirmed'])
    expect(getStructuredAgentSessionSendNotice(SESSION)).toContain('Your message was not sent.')

    setContact(false, 1)
    setContact(true, 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(3)
    expect(sendCalls()).toBe(4)
  })

  it('returns a lost local backend send once across two backend losses during the check, and leaves normal mode unchanged', async () => {
    await withLocalBackendWindow(async (ready) => {
      let checkCalls = 0
      mocks.call.mockImplementation(async (_target, method) => {
        if (method === 'agentSession.sendRecorded') {
          checkCalls += 1
          return checkCalls <= 2
            ? Promise.reject(backendUnavailable())
            : { recorded: false, neverAdmitted: true }
        }
        throw backendUnavailable()
      })

      const lost = send('lost in backend crash')
      expect(await lost.outcome).toBe('unconfirmed')
      await flush()
      expect(checkCalls).toBe(1)
      expect(mocks.handBack).not.toHaveBeenCalled()
      expect(claudeNotices().get(agentJournalSubmissionKey(lost.clientMessageId))).toMatchObject({
        sending: true,
        waiting: true,
        text: 'Sending…'
      })

      // Second backend loss during the check keeps waiting without returning or dropping the check.
      ready.fire('inc-2')
      await flush()
      expect(checkCalls).toBe(2)
      expect(mocks.handBack).not.toHaveBeenCalled()

      // Third backend answers neverAdmitted: returns once, detaches listeners.
      ready.fire('inc-3')
      await flush()
      expect(checkCalls).toBe(3)
      expect(handBackIds()).toEqual([lost.clientMessageId])
      expect(mocks.handBack.mock.calls[0]?.[5]).toMatchObject({ independent: true })
      expect(ready.size()).toBe(0)

      // Normal mode (no window.api.orcaAway): no sendRecorded check and no waiting line.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub removes backend-only orcaAway API.
      delete (globalThis.window as unknown as { api: { orcaAway?: unknown } }).api.orcaAway
      const normal = send('normal mode unconfirmed')
      expect(await normal.outcome).toBe('unconfirmed')
      await flush()
      expect(checkCalls).toBe(3)
      expect(claudeNotices().size).toBe(0)
    })
  })

  it('returns two equal local backend sends as two in order behind newer typing', async () => {
    mocks.handBack.mockImplementation((...args) =>
      Boolean(Reflect.apply(realHandBack, undefined, args))
    )
    clearNativeChatComposerDraftsForTests()
    let backendUp = false
    mocks.call.mockImplementation(async (_target, method) => {
      if (method === 'agentSession.sendRecorded' && backendUp) {
        return { recorded: false, neverAdmitted: true }
      }
      throw backendUnavailable()
    })
    try {
      await withLocalBackendWindow(async (ready) => {
        const first = send('same words')
        const second = send('same words')
        expect(await first.outcome).toBe('unconfirmed')
        await flush()
        // Follower waits for the first message's lost-send check instead of overtaking it.
        expect(sendCalls()).toBe(1)

        const scope = structuredAgentSessionDraftScopeKey(SESSION)
        updateNativeChatComposerDraft(scope, { text: 'typed meanwhile', images: [] }, 'immediate')

        backendUp = true
        ready.fire('inc-2')
        expect(await second.outcome).toBe('returned')
        await flush()
        expect(sendCalls()).toBe(1)
        expect(handBackIds()).toEqual([first.clientMessageId, second.clientMessageId])
        expect(readNativeChatComposerDraft(scope).text).toBe(
          'typed meanwhile\n\nsame words\n\nsame words'
        )
      })
    } finally {
      mocks.handBack.mockImplementation(() => true)
      clearNativeChatComposerDraftsForTests()
    }
  })

  it('lets later messages go out when a living backend gives no decision, and asks again on a new backend', async () => {
    await withLocalBackendWindow(async (ready) => {
      // Case A: slow send past 30s whose late reply throws while backend lives behaves as on main.
      let rejectSlow!: (error: unknown) => void
      let asks = 0
      mocks.call.mockImplementation((_target, method, params) =>
        method === 'agentSession.sendRecorded'
          ? ((asks += 1), Promise.resolve({ recorded: false, neverAdmitted: true }))
          : sendCalls() === 1
            ? new Promise((_resolve, reject) => (rejectSlow = reject))
            : Promise.resolve(okSubmission(params.envelope.clientOperationId, 'accepted'))
      )
      const one = send('one')
      const two = send('two')
      await flush()
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
      expect(await one.outcome).toBe('unconfirmed')
      expect(await two.outcome).toBe('recorded')
      expect(asks).toBe(0)
      expect(claudeNotices().size).toBe(0)
      rejectSlow(Object.assign(new Error('database is busy'), { code: 'runtime_error' }))
      await flush()
      const three = send('three')
      expect(await three.outcome).toBe('recorded')
      expect(asks).toBe(0)
      expect(sendCalls()).toBe(3)
      // When a new backend later starts, the still-undecided send is reconciled.
      ready.fire('inc-2')
      await flush()
      expect(asks).toBe(1)
      expect(handBackIds()).toEqual([one.clientMessageId])
      expect(ready.size()).toBe(0)

      // Living backend giving { recorded: false } without neverAdmitted releases followers and re-asks on next backend.
      resetLocalCase()
      const liveAsks = mockLocalBackend(
        (n) => (n === 1 ? { recorded: false } : { recorded: false, neverAdmitted: true }),
        () => sendCalls() > 1
      )
      const lost = send('lost then undecided')
      const after = send('after undecided')
      expect(await lost.outcome).toBe('unconfirmed')
      expect(await after.outcome).toBe('recorded')
      expect(liveAsks()).toBe(1)
      expect(claudeNotices().size).toBe(0)
      ready.fire('inc-3')
      await flush()
      expect(liveAsks()).toBe(2)
      expect(handBackIds()).toEqual([lost.clientMessageId])
      expect(ready.size()).toBe(0)

      // Both send and sendRecorded fail as unavailable with no backend gap reported: waitForOrca() releases followers.
      resetLocalCase()
      const gapAsks = mockLocalBackend(
        (n) =>
          n === 1 ? Promise.reject(backendUnavailable()) : { recorded: false, neverAdmitted: true },
        () => sendCalls() > 1
      )
      const unavail = send('unavail without loss')
      const follower = send('follower after no gap')
      expect(await unavail.outcome).toBe('unconfirmed')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await follower.outcome).toBe('recorded')
      expect(gapAsks()).toBe(1)
      expect(claudeNotices().size).toBe(0)
      ready.fire('inc-4')
      await flush()
      expect(gapAsks()).toBe(2)
      expect(handBackIds()).toEqual([unavail.clientMessageId])
      expect(ready.size()).toBe(0)

      // Stop falls through to immediate stop for an unissued send past its reservation while an older send is checked.
      resetLocalCase()
      let resolveHistory!: (value: unknown) => void
      mocks.call.mockImplementation((_target, method) =>
        method === 'agentSession.history'
          ? new Promise((resolve) => (resolveHistory = resolve))
          : new Promise(() => {})
      )
      const slow = send('slow before stop')
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
      expect(await slow.outcome).toBe('unconfirmed')
      resetStructuredAgentSessionFencesForTests()
      const pastReservation = send('past reservation')
      await flush()
      ready.fire('inc-5')
      await flush()
      stopStructuredAgentSessionSends(SESSION)
      expect(await pastReservation.outcome).toBe('returned')
      expect(handBackIds()).toEqual([pastReservation.clientMessageId])
      resolveHistory({ ok: true, page: { fence: 4 } })
      await flush()
      expect(sendCalls()).toBe(1)

      // Lingering gap notice: waitForOrca() answers back on the current run, so ask again instead of sticking;
      // if the re-ask also fails as unavailable with no new gap, waitForOrca() ends it without looping.
      for (const reaskFails of [false, true]) {
        resetLocalCase()
        let backendUp = false
        const asksAfterGap = mockLocalBackend(
          (n) =>
            n <= 2 || reaskFails
              ? Promise.reject(backendUnavailable())
              : { recorded: false, neverAdmitted: true },
          () => backendUp
        )
        const first = send('lingering one')
        const second = send('lingering two')
        expect(await first.outcome).toBe('unconfirmed')
        awayBridge.setSince(Date.now())
        await vi.advanceTimersByTimeAsync(5_000)
        backendUp = true
        awayBridge.setSince(null)
        ready.fire(`inc-gap-${reaskFails ? 'fail' : 'ok'}`)
        await vi.advanceTimersByTimeAsync(3_600_000)
        expect(asksAfterGap()).toBe(3)
        expect(await second.outcome).toBe(reaskFails ? 'recorded' : 'returned')
        expect(phases()).toEqual(reaskFails ? ['lingering one:unconfirmed'] : [])
        expect(handBackIds()).toEqual(
          reaskFails ? [] : [first.clientMessageId, second.clientMessageId]
        )
        expect(ready.size()).toBe(reaskFails ? 1 : 0)
      }
    })
  })

  it('flushes deferred Stops for failed uploads and sends behind an issued send after never-admitted, releasing the chain', async () => {
    await withLocalBackendWindow(async (ready) => {
      let backendUp = false
      mockLocalBackend(
        () =>
          backendUp
            ? { recorded: false, neverAdmitted: true }
            : Promise.reject(backendUnavailable()),
        () => backendUp
      )
      const failUpload = () => Promise.reject(new Error('upload broke'))
      const first = send('lost first')
      const stoppedUpload = send('stopped upload', { prepareAttachments: failUpload })
      const stoppedFollower = send('stopped follower')
      expect(await first.outcome).toBe('unconfirmed')
      await flush()
      stopStructuredAgentSessionSends(SESSION)
      const keptUpload = send('kept upload', { prepareAttachments: failUpload })
      await flush()
      backendUp = true
      ready.fire('inc-upload')
      await flush()
      expect(handBackIds()).toEqual([
        first.clientMessageId,
        stoppedUpload.clientMessageId,
        stoppedFollower.clientMessageId
      ])
      expect(await stoppedUpload.outcome).toBe('returned')
      expect(await stoppedFollower.outcome).toBe('returned')
      expect(getStructuredAgentSessionPendingSends(SESSION)).toMatchObject([
        { clientMessageId: keptUpload.clientMessageId, uploadState: 'failed' }
      ])
      expect(await send('after upload').outcome).toBe('recorded')

      // Deferred Stop behind an already issued send returns in order and releases its chain for later sends.
      resetLocalCase()
      const issuedCtrl = deferredSendWithCheck(true)
      const slow = send('slow first')
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
      expect(await slow.outcome).toBe('unconfirmed')
      const issued = send('already issued')
      const stoppedBehind = send('stopped behind issued')
      await flush()
      ready.fire('inc-issued')
      await flush()
      stopStructuredAgentSessionSends(SESSION)
      const unstoppedBehind = send('unstopped behind issued')
      await flush()
      issuedCtrl.resolveCheck({ recorded: false, neverAdmitted: true })
      await flush()
      expect(handBackIds()).toEqual([slow.clientMessageId, stoppedBehind.clientMessageId])
      expect(await stoppedBehind.outcome).toBe('returned')
      expect(phases()).toEqual(['already issued:sending', 'unstopped behind issued:sending'])
      issuedCtrl.resolveSecond(okSubmission(issued.clientMessageId, 'accepted'))
      expect(await issued.outcome).toBe('recorded')
      expect(await unstoppedBehind.outcome).toBe('recorded')
      expect(await send('later after chain').outcome).toBe('recorded')

      // Late recorded reply while a watched chat's check is running clears checkingLostSend so deferred Stops flush.
      resetLocalCase()
      const unsubscribe = subscribeToStructuredAgentSessionPendingSends(SESSION, () => {})
      try {
        const recordedCtrl = deferredSendWithCheck()
        const recorded = send('recorded during check')
        await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
        expect(await recorded.outcome).toBe('unconfirmed')
        ready.fire('inc-recorded')
        await flush()
        const stoppedDuringCheck = send('stopped during check')
        stopStructuredAgentSessionSends(SESSION)
        const afterRecorded = send('after recorded')
        await flush()
        expect(handBackIds()).toEqual([])
        expect(sendCalls()).toBe(1)
        recordedCtrl.resolveFirst(okSubmission(recorded.clientMessageId, 'accepted'))
        await flush()
        expect(handBackIds()).toEqual([stoppedDuringCheck.clientMessageId])
        expect(getStructuredAgentSessionPendingSends(SESSION)[0]).toMatchObject({
          clientMessageId: recorded.clientMessageId,
          phase: 'recorded',
          checkingLostSend: undefined
        })
        expect(await stoppedDuringCheck.outcome).toBe('returned')
        expect(await afterRecorded.outcome).toBe('recorded')
        expect(ready.size()).toBe(0)
      } finally {
        unsubscribe()
      }
    })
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
  afterEach(async () => {
    awayBridge.setSince(null)
    await vi.advanceTimersByTimeAsync(2_000)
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
