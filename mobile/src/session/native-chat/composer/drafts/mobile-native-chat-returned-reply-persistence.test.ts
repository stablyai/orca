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
  settleAcceptedMobileNativeChatReplies,
  settleMobileNativeChatOfflineSend
} from '../delivery/mobile-native-chat-offline-sends'
import { mobileNativeChatDraftDestination } from './mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import { DISPATCH_REJECTED_CANCELLED } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { mobileStructuredReplyLiveFinish } from '../delivery/mobile-structured-send-delivery'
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
      const errors: string[] = []
      const finish = (outcome: ReturnType<typeof mobileStructuredReplyOutcome>) =>
        settleMobileStructuredReply(id, id, outcome, (error) => errors.push(error))
      expect(finish(mobileStructuredReplyOutcome({ recorded: true }, undefined))).toBe('hold')
      expect(readMobileNativeChatInFlightSend(id)?.send.reply).toBe(true)
      expect(readMobileNativeChatOfflineSends(scope).map((send) => send.text)).toEqual([
        'Later reply'
      ])
      expect(errors).toEqual([])
      finish(mobileStructuredReplyOutcome({ recorded: true, disposition }, undefined))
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
      expect(head.replySourceMessageId).toBe('message-A')
      expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    } finally {
      closeMobileNativeChatTabDraft(scope)
    }
  }
)

it('does not resume a stopped reply that the journal recorded as rejected', () => {
  const scope = 'host\0worktree\0withdrawn-journal'
  const text = '> Original A\n\nReply A'
  try {
    const id = beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: scope + '\0stopped',
        normalizedText: text,
        boundary: { afterMessageId: null },
        sentAt: 1
      },
      'structured',
      text,
      { intent: { originalReplyDraft: 'Reply A', replySourceMessageId: 'message-A' } }
    )!
    const disposition = mobileStructuredJournalReplyDisposition(
      { dispatchState: 'rejected', reason: DISPATCH_REJECTED_CANCELLED, rejection: undefined },
      false
    )
    expect(disposition).toBe('withdrawn')
    expect(mobileStructuredReplyLiveFinish(disposition)).toBe('withdrawn')
    settleMobileStructuredReply(id, id, disposition, () => {})
    resumeMobileNativeChatOfflineSends(scope, 'A')
    expect(readMobileNativeChatInFlightSend(id)).toBeNull()
    expect(readMobileNativeChatOfflineSends(scope)).toEqual([])
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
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

  const acceptOriginal = (id: string) => id === 'original-attempt'
  settleAcceptedMobileNativeChatReplies(scope, 'A', acceptOriginal)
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
  settleAcceptedMobileNativeChatReplies(scope, 'A', acceptOriginal)
  expect(readMobileNativeChatOfflineSends(scope)).toHaveLength(3)
  for (let count = 0; count < 2; count += 1) {
    settleAcceptedMobileNativeChatReplies(scope, 'A', (id) => id === 'new-attempt')
  }
  expect(readMobileNativeChatOfflineSends(scope)).toMatchObject([
    { sessionId: 'B', clientMessageId: 'original-attempt' },
    { sessionId: 'A', clientMessageId: 'later-attempt', files: [{ path: 'context.txt' }] }
  ])
  closeMobileNativeChatTabDraft(scope)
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

it('keeps an unconfirmed retry ahead of its backlog across consecutive cold restores', () => {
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
    returnMobileNativeChatInFlightSend('retry-A')
    resumeMobileNativeChatOfflineSends(scope, 'A')
    const [head, tail] = readMobileNativeChatOfflineSends(scope)
    expect([head.text, tail.text]).toEqual([text, 'Reply B'])
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeUndefined()
    expect(beginMobileNativeChatOfflineSend(scope, head.id, true)).toBeDefined()
    settleMobileNativeChatOfflineSend(scope, head.id, true)
    expect(beginMobileNativeChatOfflineSend(scope, tail.id, false)).toBeDefined()
  } finally {
    closeMobileNativeChatTabDraft(scope)
  }
})

it('holds a recorded legacy reply until the host or loaded history supplies an outcome', () => {
  expect(mobileStructuredReplyOutcome({ recorded: true }, undefined)).toBe('hold')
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
