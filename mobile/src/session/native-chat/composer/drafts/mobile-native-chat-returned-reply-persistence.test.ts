import { expect, it, vi } from 'vitest'
import {
  beginMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSendsByScope,
  recordMobileNativeChatPriorReplyAcceptance,
  registerSavedMobileNativeChatInFlightSends,
  retireMobileNativeChatInFlightSends
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  beginMobileNativeChatOfflineSend,
  dropMobileNativeChatOfflineSends,
  queueMobileNativeChatOfflineSend,
  queueReturnedMobileNativeChatReply,
  readMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  resumeMobileNativeChatOfflineSends,
  savedMobileNativeChatOfflineSends,
  settleRecordedMobileNativeChatReplies,
  settleMobileNativeChatOfflineSend
} from '../delivery/mobile-native-chat-offline-sends'
import { mobileNativeChatDraftDestination } from './mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import { DISPATCH_REJECTED_CANCELLED } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { mobileStructuredSendDelivery } from '../delivery/mobile-structured-send-delivery'
import { answerInMobileNativeChatBox } from './mobile-native-chat-draft-table'
import { goesToMobileChat } from '../../transcript/bot-questions/mobile-bot-question-answering'
import {
  mobileStructuredJournalReplyDisposition,
  mobileStructuredReplyOutcome,
  settleMobileStructuredReply
} from '../delivery/mobile-structured-reply-recovery'
import { findReplySource } from '../../transcript/message-actions/mobile-native-chat-reply-source'
import { mobileNativeChatSendWithReply } from '../quotes/send-mobile-native-chat-reply'
import { prepareMobileStructuredSendBody } from '../delivery/mobile-structured-send-body'
import { parseSavedDrafts } from './mobile-native-chat-saved-drafts'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

it.each(['withdrawn', 'rejected'] as const)(
  'resumes only recoverable replies after a %s receipt',
  (disposition) => {
    const scope = 'host\0worktree\0direct'
    const text = '> Original A\n\nReply A'
    try {
      const id = beginMobileNativeChatInFlightSend(
        {
          draftKey: scope,
          draftDestination: mobileNativeChatDraftDestination(scope),
          draftEditGeneration: 0,
          pendingKey: scope + '\0A',
          normalizedText: text,
          boundary: { afterMessageId: null },
          sentAt: 1
        },
        'structured',
        text,
        { intent: { originalReplyDraft: 'Reply A', replySourceMessageId: 'message-A' } }
      )!
      expect(readMobileNativeChatInFlightSend(id)?.send).toMatchObject({
        reply: true,
        replySourceMessageId: 'message-A',
        queueSequence: expect.any(Number)
      })
      queueMobileNativeChatOfflineSend(scope, {
        text: 'Later reply',
        sessionId: 'A',
        skills: [],
        images: [],
        files: [],
        skillOrigin: null
      })
      const outcome = mobileStructuredReplyOutcome(
        { recorded: true, disposition, cancelled: disposition === 'withdrawn' },
        undefined
      )
      settleMobileStructuredReply(id, id, outcome, () => {})
      if (disposition === 'withdrawn') {
        resumeMobileNativeChatOfflineSends(scope, 'A')
        expect(readMobileNativeChatInFlightSend(id)).toBeNull()
        expect(readMobileNativeChatOfflineSends(scope).map((send) => send.text)).toEqual([
          'Later reply'
        ])
        return
      }
      const [head, tail] = readMobileNativeChatOfflineSends(scope)
      expect([head.text, tail.text]).toEqual([text, 'Later reply'])
      expect(head.paused).toBe('failed')
      expect(head.replySourceMessageId).toBe('message-A')
      expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    } finally {
      closeMobileNativeChatTabDraft(scope)
    }
  }
)

it('keeps the selected quote with the chat draft while the box answers an item', async () => {
  const scope = 'host\0worktree\0reply-before-answer'
  setMobileNativeChatDraftText(scope, 'Chat draft')
  const messages: string[] = []
  const send = mobileNativeChatSendWithReply(
    async (text, intent) => {
      messages.push((goesToMobileChat(text, intent, 'claude') ? 'chat: ' : 'item: ') + text)
      return true
    },
    { target: { messageId: 'source', author: 'user', excerpt: 'Original' }, clear: () => {} },
    [],
    {
      agent: 'claude',
      sendSurfaceId: scope,
      sessionOptions: null,
      structured: null,
      attachments: [],
      attachmentCount: 0
    }
  )
  try {
    const close = answerInMobileNativeChatBox(scope, 'question')
    editMobileNativeChatDraft(scope, 'Item answer')
    await send(readMobileNativeChatDraftText(scope))
    close()
    await send(readMobileNativeChatDraftText(scope))
    expect(messages).toEqual([
      'item: Item answer',
      'chat: > Replying to my earlier message:\n> Original\n\nChat draft'
    ])
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
})

it.each([false, true])(
  'does not resume a stopped reply after a generic rejection (late journal: %s)',
  (late) => {
    const scope = 'host\0worktree\0withdrawn-journal'
    const text = '> Original A\n\nReply A'
    try {
      const id = beginMobileNativeChatInFlightSend(
        {
          draftKey: scope,
          draftDestination: mobileNativeChatDraftDestination(scope),
          draftEditGeneration: 0,
          pendingKey: scope + '\0A',
          normalizedText: text,
          boundary: { afterMessageId: null },
          sentAt: 1
        },
        'structured',
        text,
        {
          clientMessageId: 'stopped',
          intent: { originalReplyDraft: 'Reply A', replySourceMessageId: 'message-A' }
        }
      )!
      const saved = readMobileNativeChatInFlightSend(id)!.send
      retireMobileNativeChatInFlightSends(scope)
      registerSavedMobileNativeChatInFlightSends(scope, [saved])
      restoreMobileNativeChatOfflineSends(scope, [], [saved])
      const loaded = mobileStructuredJournalReplyDisposition(
        { dispatchState: 'rejected', reason: DISPATCH_REJECTED_CANCELLED },
        false
      )
      const outcome = mobileStructuredReplyOutcome(
        { recorded: true, disposition: 'rejected' },
        late ? undefined : loaded
      )
      settleMobileStructuredReply(id, 'stopped', outcome, () => {})
      if (late) {
        resumeMobileNativeChatOfflineSends(scope, 'A')
        expect(beginMobileNativeChatOfflineSend(scope, id, false)).toBeUndefined()
        const queued = savedMobileNativeChatOfflineSends(scope, [])
        dropMobileNativeChatOfflineSends(scope)
        restoreMobileNativeChatOfflineSends(scope, queued)
        resumeMobileNativeChatOfflineSends(scope, 'A')
        expect(readMobileNativeChatOfflineSends(scope)[0]?.paused).toBe('unconfirmed')
        settleRecordedMobileNativeChatReplies(scope, 'A', (op) =>
          op === 'stopped' ? loaded : undefined
        )
      }
      resumeMobileNativeChatOfflineSends(scope, 'A')
      expect(readMobileNativeChatInFlightSend(id)).toBeNull()
      expect(readMobileNativeChatOfflineSends(scope)).toEqual([])
    } finally {
      closeMobileNativeChatTabDraft(scope)
    }
  }
)

it('distinguishes a live Stop from a failed reply that can be retried', () => {
  const delivery = (reason: string, rejection?: { kind: 'cancelled' }) =>
    mobileStructuredSendDelivery(
      {
        status: 'accepted',
        value: {
          clientMessageId: 'direct',
          submission: {
            clientMessageId: 'direct',
            dispatchState: 'rejected',
            reason,
            rejection,
            fence: 1,
            payloadFingerprint: 'fingerprint',
            providerItemId: null,
            submittedAt: 1,
            resolvedAt: 2
          }
        }
      },
      true
    )
  expect(delivery('Stopped', { kind: 'cancelled' })).toEqual({ outcome: 'withdrawn', error: null })
  expect(delivery(DISPATCH_REJECTED_CANCELLED)).toEqual({ outcome: 'withdrawn', error: null })
  expect(delivery('provider_write_failed').outcome).toBe('rejected')
})

it.each(['terminal', 'structured'] as const)(
  'recovers an unconfirmed %s retry ahead of its backlog',
  (kind) => {
    const scope = `host\0worktree\0${kind}`
    const text = '> Original A\n\nReply A'
    setMobileNativeChatDraftText(scope, 'Fresh draft')
    queueReturnedMobileNativeChatReply(
      scope,
      {
        id: 'first-' + kind,
        kind,
        text,
        normalizedText: text,
        sessionId: 'A',
        baselineTailMessageId: null,
        skills: [],
        images: [],
        files: [],
        reply: true,
        targetSelection: { agent: 'codex' }
      },
      'unconfirmed'
    )
    const [queued] = readMobileNativeChatOfflineSends(scope)
    queueMobileNativeChatOfflineSend(scope, {
      text: 'Later reply',
      sessionId: 'A',
      skills: [],
      images: [],
      files: [],
      skillOrigin: null
    })
    expect(beginMobileNativeChatOfflineSend(scope, queued.id, true)).toBeDefined()
    const retryId = beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: scope + '\0A',
        normalizedText: text,
        boundary: { afterMessageId: null },
        sentAt: 1
      },
      kind,
      text,
      { intent: { queued } }
    )
    const attempt = readMobileNativeChatInFlightSend(retryId!)!.send
    const savedQueue = savedMobileNativeChatOfflineSends(scope, [attempt])
    expect(savedQueue.map((send) => send.text)).toEqual(['Later reply'])
    const restored = parseSavedDrafts(
      JSON.parse(
        JSON.stringify({
          chatDrafts: { [kind]: { text: 'Fresh draft', inFlight: [attempt], queued: savedQueue } }
        })
      )
    ).get(kind)!
    retireMobileNativeChatInFlightSends(scope)
    dropMobileNativeChatOfflineSends(scope)
    registerSavedMobileNativeChatInFlightSends(scope, restored.inFlight)
    restoreMobileNativeChatOfflineSends(scope, restored.queued!, restored.inFlight)

    const [head, tail] = readMobileNativeChatOfflineSends(scope)
    expect([head, tail]).toMatchObject([
      { text, sending: true, targetSelection: { agent: 'codex' } },
      { text: 'Later reply' }
    ])
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    queueMobileNativeChatOfflineSend(scope, { ...tail, text: 'Reply B', sessionId: 'B' })
    const [, , other] = readMobileNativeChatOfflineSends(scope)
    expect(beginMobileNativeChatOfflineSend(scope, other.id, true)).toBeDefined()
    settleMobileNativeChatOfflineSend(scope, other.id, true)
    returnMobileNativeChatInFlightSend(head.id, 'failed')

    resumeMobileNativeChatOfflineSends(scope, 'A')
    expect(readMobileNativeChatDraftText(scope)).toBe('Fresh draft')
    expect(savedMobileNativeChatOfflineSends(scope, [])).toMatchObject([
      { text, sessionId: 'A', unconfirmed: true },
      { text: 'Later reply', sessionId: 'A' }
    ])
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    closeMobileNativeChatTabDraft(scope)
  }
)

it('keeps a legacy scoped reply whose earlier attempt is unknown paused', () => {
  const scope = 'host\0worktree\0legacy'
  const saved = parseSavedDrafts({
    chatDrafts: {
      legacy: {
        text: 'Fresh draft',
        queued: [{ text: 'Old queued reply', sessionId: 'A' }],
        inFlight: [
          {
            id: 'legacy-retry',
            kind: 'structured',
            text: '> Replying to my earlier message:\n> Original A\n\nReply A',
            normalizedText: 'reply a',
            sessionId: 'A'
          }
        ]
      }
    }
  }).get('legacy')!
  registerSavedMobileNativeChatInFlightSends(scope, saved.inFlight)
  restoreMobileNativeChatOfflineSends(scope, saved.queued!, saved.inFlight)
  returnMobileNativeChatInFlightSend('legacy-retry', 'failed')
  resumeMobileNativeChatOfflineSends(scope, 'A')

  expect(readMobileNativeChatOfflineSends(scope).map((send) => send.paused)).toEqual([
    'unconfirmed',
    'unconfirmed'
  ])
  closeMobileNativeChatTabDraft(scope)
})

it('settles a restored reply only for its current operation in the original session', () => {
  const scope = 'host\0worktree\0late'
  const text = 'Same reply text'
  const attempt = {
    id: 'local-queue-entry',
    kind: 'structured' as const,
    clientMessageId: 'original-attempt',
    text,
    normalizedText: text,
    sessionId: 'A',
    baselineTailMessageId: null,
    skills: [],
    images: [],
    files: [],
    reply: true as const
  }
  queueReturnedMobileNativeChatReply(scope, attempt, 'unconfirmed')
  const [first] = readMobileNativeChatOfflineSends(scope)
  queueMobileNativeChatOfflineSend(scope, { ...first, sessionId: 'B' })
  queueMobileNativeChatOfflineSend(scope, {
    ...first,
    clientMessageId: 'later-attempt',
    files: [
      { id: 'file', path: 'context.txt', name: 'context.txt', mime: 'text/plain', byteLength: 1 }
    ]
  })

  const saved = parseSavedDrafts(
    JSON.parse(
      JSON.stringify({
        chatDrafts: {
          late: { text: 'Fresh draft', queued: savedMobileNativeChatOfflineSends(scope, []) }
        }
      })
    )
  ).get('late')!
  dropMobileNativeChatOfflineSends(scope)
  restoreMobileNativeChatOfflineSends(scope, saved.queued!, saved.inFlight)
  const [head] = readMobileNativeChatOfflineSends(scope)
  expect(head.clientMessageId).toBe('original-attempt')
  expect(beginMobileNativeChatOfflineSend(scope, head.id, true)).toBeDefined()

  const acceptOriginal = (id: string) =>
    id === 'original-attempt' ? ('accepted' as const) : undefined
  settleRecordedMobileNativeChatReplies(scope, 'A', acceptOriginal)
  expect(readMobileNativeChatOfflineSends(scope)).toHaveLength(3)
  queueReturnedMobileNativeChatReply(
    scope,
    {
      ...attempt,
      id: head.id,
      clientMessageId: 'new-attempt'
    },
    'unconfirmed'
  )
  settleRecordedMobileNativeChatReplies(scope, 'A', acceptOriginal)
  expect(readMobileNativeChatOfflineSends(scope)).toHaveLength(3)
  for (let count = 0; count < 2; count += 1) {
    settleRecordedMobileNativeChatReplies(scope, 'A', (id) =>
      id === 'new-attempt' ? 'accepted' : undefined
    )
  }
  expect(readMobileNativeChatOfflineSends(scope)).toMatchObject([
    { sessionId: 'B', clientMessageId: 'original-attempt' },
    { sessionId: 'A', clientMessageId: 'later-attempt', files: [{ path: 'context.txt' }] }
  ])
  closeMobileNativeChatTabDraft(scope)
})

it('allows Resume after the journal proves an ambiguous reply was refused without Stop', () => {
  const scope = 'host\0worktree\0late-refusal'
  const send = {
    text: 'Retry this',
    sessionId: 'A',
    clientMessageId: 'latest',
    skills: [],
    images: [],
    files: [],
    skillOrigin: null,
    paused: 'unconfirmed' as const
  }
  try {
    queueMobileNativeChatOfflineSend(scope, send)
    queueMobileNativeChatOfflineSend(scope, {
      ...send,
      clientMessageId: 'retry',
      priorClientMessageIds: ['unresolved']
    })
    const rejection = mobileStructuredJournalReplyDisposition(
      { dispatchState: 'rejected', reason: 'provider_write_failed' },
      false
    )
    settleRecordedMobileNativeChatReplies(scope, 'A', (id) =>
      id === 'latest' || id === 'retry' ? rejection : undefined
    )
    expect(readMobileNativeChatOfflineSends(scope).map((row) => row.paused)).toEqual([
      'failed',
      'unconfirmed'
    ])
    resumeMobileNativeChatOfflineSends(scope, 'A')
    expect(readMobileNativeChatOfflineSends(scope).map((row) => row.paused)).toEqual([
      undefined,
      'unconfirmed'
    ])
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
})

it('keeps a proven older acceptance through restart without settling the active retry early', () => {
  const scope = 'host\0worktree\0attempts'
  const text = 'Same text'
  const content = { text, sessionId: 'A', skills: [], images: [], files: [], skillOrigin: null }
  setMobileNativeChatDraftText(scope, 'Fresh draft')
  queueMobileNativeChatOfflineSend(scope, {
    ...content,
    clientMessageId: 'first-operation',
    paused: 'unconfirmed'
  })
  queueMobileNativeChatOfflineSend(scope, content)
  const origin = {
    draftKey: scope,
    draftDestination: mobileNativeChatDraftDestination(scope),
    draftEditGeneration: 0,
    pendingKey: scope + '\0A',
    normalizedText: text,
    boundary: { afterMessageId: null },
    sentAt: 1
  }
  for (const clientMessageId of ['second-operation', 'third-operation']) {
    const [head] = readMobileNativeChatOfflineSends(scope)
    expect(beginMobileNativeChatOfflineSend(scope, head.id, true)).toBeDefined()
    const id = beginMobileNativeChatInFlightSend(origin, 'structured', text, {
      clientMessageId,
      intent: { queued: head }
    })!
    if (clientMessageId === 'second-operation') {
      returnMobileNativeChatInFlightSend(id)
    }
  }
  const [head, tail] = readMobileNativeChatOfflineSends(scope)
  const accepted = (id: string) => id === 'first-operation'
  recordMobileNativeChatPriorReplyAcceptance(scope, 'B', accepted)
  expect(readMobileNativeChatInFlightSend(head.id)?.send.priorAttemptAccepted).toBeUndefined()
  recordMobileNativeChatPriorReplyAcceptance(scope, 'A', accepted)
  recordMobileNativeChatPriorReplyAcceptance(scope, 'A', accepted)
  const active = readMobileNativeChatInFlightSend(head.id)!.send
  expect(active).toMatchObject({
    clientMessageId: 'third-operation',
    priorClientMessageIds: ['first-operation', 'second-operation'],
    priorAttemptAccepted: true
  })
  expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
  const restored = parseSavedDrafts(
    JSON.parse(
      JSON.stringify({
        chatDrafts: {
          attempts: {
            text: 'Fresh draft',
            inFlight: [active],
            queued: savedMobileNativeChatOfflineSends(scope, [active])
          }
        }
      })
    )
  ).get('attempts')!
  retireMobileNativeChatInFlightSends(scope)
  dropMobileNativeChatOfflineSends(scope)
  registerSavedMobileNativeChatInFlightSends(scope, restored.inFlight)
  restoreMobileNativeChatOfflineSends(scope, restored.queued!, restored.inFlight)
  expect(readMobileNativeChatOfflineSends(scope)[0].sending).toBe(true)

  returnMobileNativeChatInFlightSend(head.id, 'failed')
  resumeMobileNativeChatOfflineSends(scope, 'A')
  expect(readMobileNativeChatDraftText(scope)).toBe('Fresh draft')
  expect(savedMobileNativeChatOfflineSends(scope, [])).toMatchObject([content])
  expect(readMobileNativeChatOfflineSends(scope)[0].paused).toBeUndefined()
  closeMobileNativeChatTabDraft(scope)
})

it('preserves a restored reply between older and newer backlog across consecutive cold restores', () => {
  const tab = 'cold-order'
  const scope = 'host\0worktree\0' + tab
  const reply = '> Original A\n\nReply A'
  let snapshot: unknown = {
    chatDrafts: {
      [tab]: {
        text: 'Fresh draft',
        inFlight: [
          {
            id: 'retry-A',
            kind: 'structured',
            clientMessageId: 'operation-A',
            sessionId: 'A',
            text: reply,
            normalizedText: reply,
            reply: true,
            queueSequence: 10_001
          }
        ],
        queued: [
          { text: 'Earlier', sessionId: 'A', seq: 10_000 },
          { text: 'Later', sessionId: 'A', seq: 10_002 }
        ]
      }
    }
  }
  try {
    for (let reload = 0; reload < 2; reload += 1) {
      const restored = parseSavedDrafts(snapshot).get(tab)!
      registerSavedMobileNativeChatInFlightSends(scope, restored.inFlight)
      restoreMobileNativeChatOfflineSends(scope, restored.queued!, restored.inFlight)
      const inFlight = readMobileNativeChatInFlightSendsByScope().get(scope)!
      expect(inFlight[0].queueSequence).toBe(readMobileNativeChatOfflineSends(scope)[1].seq)
      snapshot = JSON.parse(
        JSON.stringify({
          chatDrafts: {
            [tab]: {
              text: restored.text,
              inFlight,
              queued: savedMobileNativeChatOfflineSends(scope, inFlight)
            }
          }
        })
      )
      if (reload === 0) {
        retireMobileNativeChatInFlightSends(scope)
        dropMobileNativeChatOfflineSends(scope)
      }
    }
    expect(readMobileNativeChatOfflineSends(scope).map(({ text }) => text)).toEqual([
      'Earlier',
      reply,
      'Later'
    ])
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
})

it('returns a recorded-only reply visibly paused with its files after cold restores', () => {
  const tab = 'cold-restore'
  const scope = 'host\0worktree\0' + tab
  const text = '> Original A\n\nReply A'
  let snapshot: unknown = {
    chatDrafts: {
      [tab]: {
        text: 'Fresh draft',
        inFlight: [
          {
            id: 'retry-A',
            kind: 'structured',
            clientMessageId: 'operation-A',
            files: [
              { path: 'context.txt', name: 'context.txt', mime: 'text/plain', byteLength: 1 }
            ],
            sessionId: 'A',
            text,
            normalizedText: text,
            reply: true,
            queueSequence: 10_000
          }
        ],
        queued: [{ text: 'Reply B', sessionId: 'A', seq: 10_001 }]
      }
    }
  }
  try {
    for (let reload = 0; reload < 2; reload += 1) {
      const restored = parseSavedDrafts(snapshot).get(tab)!
      registerSavedMobileNativeChatInFlightSends(scope, restored.inFlight)
      restoreMobileNativeChatOfflineSends(scope, restored.queued!, restored.inFlight)
      const inFlight = readMobileNativeChatInFlightSendsByScope().get(scope)!
      snapshot = JSON.parse(
        JSON.stringify({
          chatDrafts: {
            [tab]: {
              text: restored.text,
              inFlight,
              queued: savedMobileNativeChatOfflineSends(scope, inFlight)
            }
          }
        })
      )
      if (reload === 0) {
        retireMobileNativeChatInFlightSends(scope)
        dropMobileNativeChatOfflineSends(scope)
      }
    }
    const outcome = mobileStructuredReplyOutcome({ recorded: true }, undefined)
    settleMobileStructuredReply('retry-A', 'operation-A', outcome, () => {})
    expect(readMobileNativeChatInFlightSend('retry-A')).toBeNull()
    resumeMobileNativeChatOfflineSends(scope, 'A')
    const [head, tail] = readMobileNativeChatOfflineSends(scope)
    expect([head.text, tail.text]).toEqual([text, 'Reply B'])
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    expect(head.sending).toBeUndefined()
    expect(head.paused).toBe('unconfirmed')
    expect(head.files).toMatchObject([{ path: 'context.txt' }])
    expect(beginMobileNativeChatOfflineSend(scope, head.id, false)).toBeUndefined()
    expect(beginMobileNativeChatOfflineSend(scope, head.id, true)).toBeDefined()
    settleMobileNativeChatOfflineSend(scope, head.id, true)
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeDefined()
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
})

it('keeps legacy receipts ambiguous until the journal distinguishes Stop from rejection', () => {
  const legacy = { recorded: true, disposition: 'rejected' } as const
  expect(mobileStructuredReplyOutcome(legacy, undefined)).toBeUndefined()
  expect(mobileStructuredReplyOutcome(legacy, 'withdrawn')).toBe('withdrawn')
  expect(mobileStructuredReplyOutcome(legacy, 'rejected')).toBe('rejected')
  expect(
    mobileStructuredReplyOutcome({ recorded: false, disposition: 'rejected' }, undefined)
  ).toBe('rejected')
  expect(mobileStructuredReplyOutcome({ recorded: true }, 'waiting')).toBe('waiting')
  expect(mobileStructuredReplyOutcome({ recorded: true }, 'rejected')).toBe('rejected')
  expect(
    mobileStructuredReplyOutcome({ recorded: true, disposition: 'withdrawn' }, 'waiting')
  ).toBe('withdrawn')
  expect(mobileStructuredReplyOutcome({ recorded: false }, undefined)).toBeUndefined()
})

it('follows a saved reply id across pages even when newer excerpts match', () => {
  const row = (id: string) => ({
    id,
    role: 'user' as const,
    source: 'transcript' as const,
    timestamp: null,
    blocks: [{ type: 'text' as const, text: 'same' }]
  })
  const quote = { author: 'user' as const, label: null, excerpt: 'same', rest: 'answer' }
  const rows = [row('one'), row('two'), row('reply')]
  const original = row('original')
  expect(findReplySource(rows, true, 'reply', quote, 'original')).toBeUndefined()
  expect(findReplySource([original, ...rows], false, 'reply', quote, 'original')).toBe(original)
  expect(findReplySource(rows.slice(1), false, 'reply', quote, 'original')).toBeNull()
  expect(findReplySource(rows, true, 'reply', quote, undefined)).toBeNull()
  expect(findReplySource(rows.slice(1), false, 'reply', quote, undefined)).toBe(rows[1])
})

it('keeps an oversized quoted reply editable before offline queue ownership transfers', async () => {
  const scope = 'host\0worktree\0oversize'
  const draft = 'x'.repeat(261900)
  const images = [{ id: 'image', path: '/image.png', previewUri: '' }]
  const target = { messageId: 'source', author: 'user' as const, excerpt: 'q'.repeat(500) }
  let selected = true
  const send = mobileNativeChatSendWithReply(
    async (text, intent) => {
      queueMobileNativeChatOfflineSend(scope, {
        text,
        sessionId: 'A',
        replySourceMessageId: intent?.replySourceMessageId,
        skills: [],
        images,
        files: [],
        skillOrigin: null
      })
      return true
    },
    {
      target,
      clear: () => {
        selected = false
      }
    },
    [],
    {
      agent: 'claude',
      sendSurfaceId: scope,
      sessionOptions: null,
      attachments: images,
      attachmentCount: 1,
      structured: {
        catalog: { reported: undefined, conversationCommands: undefined },
        files: [],
        onRemoveFile: () => {}
      }
    }
  )
  try {
    expect(prepareMobileStructuredSendBody(draft, images, []).ok).toBe(true)
    expect(await send(draft)).toBe(false)
    expect(selected).toBe(true)
    expect(readMobileNativeChatOfflineSends(scope)).toEqual([])
    expect(await send('short')).toBe(true)
    expect(readMobileNativeChatOfflineSends(scope)).toMatchObject([
      {
        text: '> Replying to my earlier message:\n> ' + target.excerpt + '\n\nshort',
        replySourceMessageId: 'source'
      }
    ])
  } finally {
    dropMobileNativeChatOfflineSends(scope)
  }
})
