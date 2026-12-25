import { projectStructuredAgentSessionMessages } from '@/components/native-chat/conversation/projection/structured-agent-session-message-projection'
import { orderNativeChatDisplayMessages } from '../../../../../../../shared/native-chat/transcript/messages/native-chat-message-order'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'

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
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test-fixture'

import {
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  runtimes
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-runtime'
import { UPLOAD_STALL_TIMEOUT_MS } from '@/components/native-chat/session/structured/delivery/structured-agent-session-upload-queue'
import type { StructuredAgentSessionAttachmentPreparationControls } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-slot'
import {
  reserveStructuredAgentSessionSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  settleStructuredAgentSessionSendsFromJournal,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import {
  getStructuredAgentSessionPendingSends,
  getStructuredAgentSessionSendNotice,
  holdStructuredAgentSessionSends,
  structuredAgentSessionSendOut,
  subscribeToStructuredAgentSessionPendingSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'
import { getStructuredAgentSessionReadOwner } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner'
import { structuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store/index'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { SHARED_BOT_HOST_ERRORS } from '../../../../../../../shared/bots/shared-bot-hosts'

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

  it('holds a message for a shared agent’s away host with no status probe or fence read first', async () => {
    vi.stubGlobal('window', {
      api: {
        sharedBotHosts: {
          list: async () => ({ hosts: [{ environmentId: 'shared-env' }], sharing: true }),
          onChanged: () => () => {}
        }
      }
    })
    const uninstall = installSharedBotHostCatalog()
    await flush()
    const shared = { kind: 'environment', environmentId: 'shared-env' } as const
    mocks.call.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'agentSession.send',
        ok: false,
        error: { code: SHARED_BOT_HOST_ERRORS.held, message: 'Waiting for Jinwoo Hong’s computer' }
      })
    )
    const sent = sendStructuredAgentSessionMessage({
      sessionId: 'shared-chat-1',
      target: shared,
      text: 'while away'
    })
    await vi.runAllTimersAsync()
    expect(await sent?.outcome).toBe('recorded')
    expect(mocks.call.mock.calls.map((call) => call[1])).toEqual(['agentSession.send'])
    expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
      envelope: { expectedRuntimeFence: null }
    })
    expect(mocks.handBack).not.toHaveBeenCalled()
    // The shared host's held list draws it from here on, not this send.
    expect(getStructuredAgentSessionPendingSends('shared-chat-1')).toEqual([])
    uninstall()
    vi.unstubAllGlobals()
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

  it('chains follow-up sends behind an unsettled staged launch reservation without overtaking it', async () => {
    const calls = deferredCalls()
    const reserved = reserveStructuredAgentSessionSend({
      sessionId: SESSION,
      text: 'launch prompt'
    })
    expect(reserved).not.toBeNull()
    const followUp = send('follow-up')
    await flush()
    expect(calls).toHaveLength(0)

    const sent = reserved!.send(target)
    expect(sent).not.toBeNull()
    await flush()
    expect(calls).toHaveLength(1)
    expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'launch prompt' }] }
    })

    calls[0]!.resolve(okSubmission(reserved!.clientMessageId, 'accepted'))
    expect(await reserved!.outcome).toBe('recorded')
    await flush()
    expect(calls).toHaveLength(2)
    expect(mocks.call.mock.calls[1]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'follow-up' }] }
    })
    calls[1]!.resolve(okSubmission(followUp.clientMessageId, 'accepted'))
    expect(await followUp.outcome).toBe('recorded')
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

  it('renders chained pending sends after newly recorded host rows even with a +6s host timestamp and stale cursor', async () => {
    const stop = subscribeToStructuredAgentSessionPendingSends(SESSION, () => {})
    const owner = getStructuredAgentSessionReadOwner(SESSION, target)
    const baseSnapshot = owner.getSnapshot()
    const snapshotSpy = vi.spyOn(owner, 'getSnapshot').mockReturnValue({
      ...baseSnapshot,
      state: { ...baseSnapshot.state, cursor: { epoch: 'e', sequence: 10 } }
    })
    try {
      const calls = deferredCalls()
      const a = send('A', { now: 1000 })
      const b = send('B', { now: 1050 })
      const c = send('C', { now: 1100 })
      await flush()

      // Host records A at sequence 11 (reply arrives before journal cursor advances past 10),
      // so B begins dispatching while the read owner's cursor is still stale.
      calls[0]!.resolve({
        ...okSubmission(a.clientMessageId, 'accepted'),
        cursor: { epoch: 'e', sequence: 11 }
      })
      expect(await a.outcome).toBe('recorded')
      await flush()

      // Journal delivers A (host timestamp +6s later than B's client queuedAt) and A's reply while B and C are still sending.
      const journalItems: AgentJournalRenderItem[] = [
        {
          itemId: agentJournalSubmissionKey(a.clientMessageId),
          revision: 0,
          sequence: 11,
          observedAt: 7000,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'A' }] }
        },
        {
          itemId: 'reply-to-a',
          revision: 0,
          sequence: 12,
          observedAt: 7500,
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'A reply' }] }
        }
      ]
      const projected = projectStructuredAgentSessionMessages(
        journalItems,
        getStructuredAgentSessionPendingSends(SESSION),
        [submission(a.clientMessageId, 'accepted')]
      )
      const ordered = orderNativeChatDisplayMessages(projected)
      expect(ordered.map((message) => message.id)).toEqual([
        agentJournalSubmissionKey(a.clientMessageId),
        'reply-to-a',
        agentJournalSubmissionKey(b.clientMessageId),
        agentJournalSubmissionKey(c.clientMessageId)
      ])

      // Even if B later times out as unconfirmed, its captured afterSequence reflects A's recorded cursor (11),
      // so B stays anchored after A (never jumping above A).
      expect(
        getStructuredAgentSessionPendingSends(SESSION).find(
          (entry) => entry.clientMessageId === b.clientMessageId
        )?.afterSequence
      ).toBe(11)
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
      expect(await b.outcome).toBe('unconfirmed')
      const afterTimeout = orderNativeChatDisplayMessages(
        projectStructuredAgentSessionMessages(
          journalItems,
          getStructuredAgentSessionPendingSends(SESSION),
          [submission(a.clientMessageId, 'accepted')]
        )
      )
      const idsAfterTimeout = afterTimeout.map((message) => message.id)
      expect(idsAfterTimeout.indexOf(agentJournalSubmissionKey(b.clientMessageId))).toBeGreaterThan(
        idsAfterTimeout.indexOf(agentJournalSubmissionKey(a.clientMessageId))
      )
    } finally {
      snapshotSpy.mockRestore()
      stop()
    }
  })

  it('keeps an open chat drawing a send until a read covers its acknowledgement', async () => {
    const stop = subscribeToStructuredAgentSessionPendingSends(SESSION, () => {})
    const calls = deferredCalls()
    const a = send('a')
    await flush()
    settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], { epoch: 'e', sequence: 5 })
    expect(phases()).toEqual(['a:sending'])
    calls[0].resolve(okSubmission(a.clientMessageId, 'accepted'))
    expect(await a.outcome).toBe('recorded')
    // The reply beat the history: the bubble stays, without blocking the next send.
    expect(phases()).toEqual(['a:recorded'])
    expect(structuredAgentSessionSendOut(SESSION)).toBe(false)
    settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], { epoch: 'e', sequence: 0 })
    expect(phases()).toEqual(['a:recorded'])
    settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], { epoch: 'other', sequence: 5 })
    expect(phases()).toEqual(['a:recorded'])
    settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], { epoch: 'e', sequence: 5 })
    expect(phases()).toEqual([])
    stop()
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

  it('gives back only the message its paired host proves it never got, once contact held for the whole wait', async () => {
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
    let asked = 0
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.sendRecorded') {
        asked += 1
        if (asked === 1) {
          throw new Error('Timed out waiting for the remote Orca runtime to respond')
        }
        return { recorded: false, neverAdmitted: lostIds.includes(params.clientMessageId) }
      }
      throw new Error('connection closed')
    })
    const paired = { target: { kind: 'environment', environmentId } } as const
    const lost = send('lost', paired)
    send('unproven', paired)
    const kept = send('kept', { ...paired, callerKeepsText: true })
    lostIds.push(lost.clientMessageId, kept.clientMessageId)
    expect(await kept.outcome).toBe('unconfirmed')

    await vi.advanceTimersByTimeAsync(60_000)
    setContact(false, 0)
    await vi.advanceTimersByTimeAsync(120_000)
    setContact(true, 1)
    await vi.advanceTimersByTimeAsync(74_999)
    expect(asked).toBe(0)
    // The host's first answer is lost with contact unchanged, so it is asked again.
    await vi.advanceTimersByTimeAsync(75_000)
    expect(phases()).toEqual(['lost:unconfirmed', 'unproven:unconfirmed', 'kept:unconfirmed'])
    expect(mocks.handBack).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(getStructuredAgentSessionSendNotice(SESSION)).toContain('Your message was not sent.')
    await vi.advanceTimersByTimeAsync(300_000)
    expect(phases()).toEqual(['unproven:unconfirmed', 'kept:unconfirmed'])
    expect(asked).toBe(3)
    expect(mocks.handBack.mock.calls.map((call) => call[1])).toEqual([lost.clientMessageId])
    expect(sendCalls()).toBe(3)
  })

  // Re-pairing refusals occur locally before forwarding, proving nothing was sent.
  it.each([false, true])(
    'returns a local pre-forwarding refusal even after deadline (%s)',
    async (late) => {
      const calls = deferredCalls()
      const a = send('a')
      await flush()
      if (late) {
        await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
        expect(await a.outcome).toBe('unconfirmed')
        expect(mocks.handBack).not.toHaveBeenCalled()
      }
      calls[0].reject(
        new RuntimeRpcCallError({
          id: 'agentSession.send',
          ok: false,
          error: {
            code: 'runtime_environment_changed',
            message: 'Runtime environment pairing changed; refresh and try again'
          },
          _meta: { runtimeId: 'runtime-1' }
        })
      )
      await flush()
      expect(await a.outcome).toBe(late ? 'unconfirmed' : 'returned')
      expect(mocks.handBack).toHaveBeenCalledOnce()
      expect(phases()).toEqual([])
      expect(getStructuredAgentSessionSendNotice(SESSION)).toContain('Your message was not sent.')
      expect(getStructuredAgentSessionSendNotice(SESSION)).not.toContain("couldn't confirm")
      expect(sendCalls()).toBe(1)
    }
  )

  it('frees the chat and answers the caller when putting the text back throws', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.handBack.mockImplementationOnce(() => {
      throw new Error('draft write failed')
    })
    mocks.call.mockResolvedValueOnce(refusedSend)
    const a = send('a')
    expect(await a.outcome).toBe('returned')
    expect(structuredAgentSessionSendOut(SESSION)).toBe(false)
    expect(phases()).toEqual([])
    expect(getStructuredAgentSessionSendNotice(SESSION)).toContain("Couldn't save your message.")
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
    deferredCalls()
    send('b')
    expect(phases()).toEqual(['b:sending'])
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

  it('fails an upload after no progress for the stall limit, while advancing progress resets the timer', async () => {
    const calls = deferredCalls()
    const attempts: {
      finish: () => void
      controls?: StructuredAgentSessionAttachmentPreparationControls
    }[] = []
    const prepareAttachments = <T extends { text: string }>(
      input: T,
      _isCurrent: () => boolean,
      controls?: StructuredAgentSessionAttachmentPreparationControls
    ) =>
      new Promise<T>((resolve) => {
        attempts.push({
          finish: () => resolve({ ...input, text: `${input.text}:uploaded` }),
          controls
        })
      })

    const stalled = send('big video', { prepareAttachments })
    await flush()
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.controls?.signal?.aborted).toBe(false)

    // Zero progress for UPLOAD_STALL_TIMEOUT_MS aborts the upload and marks it failed with a stall notice.
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS)
    expect(attempts[0]?.controls?.signal?.aborted).toBe(true)
    expect(attempts[0]?.controls?.signal?.reason).toBe('stalled')
    expect(vi.getTimerCount()).toBe(0)
    const stallNotice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(stalled.clientMessageId))
    expect(stallNotice).toMatchObject({
      sending: true,
      text: 'Upload stalled — check your connection and retry'
    })
    expect(stallNotice?.onRetry).toBeTypeOf('function')
    expect(stallNotice?.onDismiss).toBeTypeOf('function')

    // Retrying with steady progress past 2x the stall limit stays alive and succeeds.
    stallNotice!.onRetry!()
    expect(attempts).toHaveLength(2)
    for (let step = 0; step < 3; step += 1) {
      await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS - 1_000)
      attempts[1]?.controls?.onProgress?.()
    }
    expect(attempts[1]?.controls?.signal?.aborted).toBe(false)
    attempts[1]!.finish()
    await flush()
    expect(sendCalls()).toBe(1)
    expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
      body: { blocks: [{ type: 'text', text: 'big video:uploaded' }] }
    })
    calls[0]!.resolve(okSubmission(stalled.clientMessageId, 'accepted'))
    expect(await stalled.outcome).toBe('recorded')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts and restores the draft when dismissing an uploading or failed send', async () => {
    const calls = deferredCalls()
    const attempts: {
      finish: () => void
      fail: () => void
      controls?: StructuredAgentSessionAttachmentPreparationControls
    }[] = []
    const prepareAttachments = <T extends { text: string }>(
      input: T,
      _isCurrent: () => boolean,
      controls?: StructuredAgentSessionAttachmentPreparationControls
    ) =>
      new Promise<T>((resolve, reject) => {
        attempts.push({
          finish: () => resolve({ ...input, text: `${input.text}:uploaded` }),
          fail: () => reject(new Error('network error')),
          controls
        })
      })

    const uploading = send('clip @/tmp/clip.mov', {
      attachments: [{ path: '/tmp/shot.png', previewUri: 'blob:shot' }],
      prepareAttachments
    })
    await flush()
    const uploadingNotice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(uploading.clientMessageId))

    uploadingNotice!.onDismiss!()
    expect(attempts[0]?.controls?.signal?.aborted).toBe(true)
    expect(attempts[0]?.controls?.signal?.reason).toBe('dismiss')
    expect(await uploading.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    // Late upload completion after Dismiss must be ignored.
    attempts[0]!.finish()
    await flush()
    expect(sendCalls()).toBe(0)

    // Dismissing a failed upload also restores the draft and leaves later sends unblocked.
    const failed = send('retry me', { prepareAttachments })
    attempts[1]!.fail()
    await flush()
    const failedNotice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(failed.clientMessageId))
    failedNotice!.onDismiss!()
    expect(await failed.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(2)

    const after = send('after')
    await flush()
    expect(sendCalls()).toBe(1)
    calls[0]!.resolve(okSubmission(after.clientMessageId, 'accepted'))
    expect(await after.outcome).toBe('recorded')
  })

  it('does not re-arm the stall timer or overwrite failure reason when late progress arrives after rejection', async () => {
    let failAttempt!: () => void
    let capturedControls: StructuredAgentSessionAttachmentPreparationControls | undefined
    const prepareAttachments = <T extends { text: string }>(
      _input: T,
      _isCurrent: () => boolean,
      controls?: StructuredAgentSessionAttachmentPreparationControls
    ) =>
      new Promise<T>((_resolve, reject) => {
        capturedControls = controls
        failAttempt = () => reject(new Error('file 1 failed'))
      })

    const failed = send('multi-file', { prepareAttachments })
    await flush()
    failAttempt()
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    const before = getStructuredAgentSessionPendingSends(SESSION).find(
      (entry) => entry.clientMessageId === failed.clientMessageId
    )
    expect(before?.uploadState).toBe('failed')
    expect(before?.uploadFailureReason).toBeUndefined()

    const publications = vi.fn()
    const unsubscribe = subscribeToStructuredAgentSessionPendingSends(SESSION, publications)
    // Simulate a sibling file finishing after file 1 already rejected the attempt.
    capturedControls?.onProgress?.()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS * 2)
    expect(vi.getTimerCount()).toBe(0)
    expect(publications).not.toHaveBeenCalled()
    const after = getStructuredAgentSessionPendingSends(SESSION).find(
      (entry) => entry.clientMessageId === failed.clientMessageId
    )
    expect(after?.uploadState).toBe('failed')
    expect(after?.uploadFailureReason).toBeUndefined()
    unsubscribe()
  })

  it('hands back the original staged draft body when dismissed while waiting on a FIFO predecessor after upload finishes', async () => {
    const calls = deferredCalls()
    const first = send('first in flight')
    await flush()
    expect(calls).toHaveLength(1)

    let finishUpload!: () => void
    const prepareAttachments = <T extends { text: string }>(input: T) =>
      new Promise<T>((resolve) => {
        finishUpload = () => resolve({ ...input, text: 'review @/host/.orca/uploads/report.pdf' })
      })

    const second = send('review @/local/report.pdf', { prepareAttachments })
    await flush()
    // Upload finishes while `first` is still in flight, so `second` waits on the FIFO chain.
    finishUpload()
    await flush()
    expect(sendCalls()).toBe(1)

    const notice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(second.clientMessageId))
    notice!.onDismiss!()
    expect(await second.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(mocks.handBack.mock.calls[0]?.[2]).toMatchObject({
      blocks: [{ type: 'text', text: 'review @/local/report.pdf' }]
    })

    // Settling `first` must not dispatch the dismissed `second`.
    calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
    expect(await first.outcome).toBe('recorded')
    await flush()
    expect(sendCalls()).toBe(1)
  })

  it('aborts the attempt signal when attachment preparation fails so sibling uploads cannot keep running after Dismiss', async () => {
    let failAttempt!: () => void
    let capturedControls: StructuredAgentSessionAttachmentPreparationControls | undefined
    const prepareAttachments = <T extends { text: string }>(
      _input: T,
      _isCurrent: () => boolean,
      controls?: StructuredAgentSessionAttachmentPreparationControls
    ) =>
      new Promise<T>((_resolve, reject) => {
        capturedControls = controls
        failAttempt = () => reject(new Error('file A failed'))
      })

    const failed = send('two files', { prepareAttachments })
    await flush()
    expect(capturedControls?.signal?.aborted).toBe(false)

    failAttempt()
    await flush()
    expect(capturedControls?.signal?.aborted).toBe(true)
    expect(capturedControls?.signal?.reason).toBe('failed')

    const notice = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends(SESSION),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    }).get(agentJournalSubmissionKey(failed.clientMessageId))
    notice!.onDismiss!()
    expect(await failed.outcome).toBe('returned')
  })
})
