// Real-wiring tests for self-chat request forwarding (item 906): custody handoff, answer routing,
// fallback wording, drops, restarts, multi-question disambiguation, worker linking, and the
// mid-turn retirement race. Uses only invented agent names and session ids.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  getQuestionTaker,
  sessionMailTaker
} from '../../../../orchestration/db/messages/mail-taker'
import {
  forwardedOriginalsOf,
  isBotRequestForward
} from '../../../../orchestration/db/bot-requests/bot-request-forwards'
import { QuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { linkWorkerToQuestion } from '../worker/start/worker-question-link'
import { botQuestionNotices, noteBotQuestionFailure } from './bot-question-notices'
import { dropUnreadBotRequests } from './bot-request-outcome'
import { chatReplyFollowUp } from './reply-follow-up'
import type * as RecipientRouting from './recipient-routing'
import {
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  RANGER_CHAT,
  RANGER_THREAD,
  caller,
  journals,
  message,
  setupBotMail
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

const FIXED_MS = 1_800_000_000_000

const mailSource = (mailbox: string, messageIds: readonly string[]) => ({
  kind: 'agent' as const,
  senders: [],
  orchestration: {
    message: 'mail-notice' as const,
    mailbox,
    dispatchId: null,
    messages: messageIds.map((messageId) => ({
      messageId,
      runId: 'run_legacy_local',
      from: `orca_session_id:${RANGER_THREAD}`
    }))
  }
})

describe('self-chat request forwarding', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let runningSessions: Set<string>
  let failedTurns: Map<string, { id: string; outcome: 'failure' }>
  let reconciler: QuestionReconciler
  let stopReconciler: () => void
  const tempDirs: string[] = []

  function startReconcilerFor(
    db: OrchestrationDb,
    runtime: ReturnType<typeof setupBotMail>['runtime']
  ) {
    const rec = new QuestionReconciler(db, {
      reads: {
        liveSession: (root) => root,
        chatRunning: async (sessionId) => runningSessions.has(sessionId),
        chatReceiving: (mailboxHandle) =>
          mailboxHandle.startsWith('orca_session_id:')
            ? mailboxHandle.slice('orca_session_id:'.length)
            : null,
        chatHandingOver: () => false,
        terminal: () => null,
        terminalHandingOver: () => false
      },
      notices: (taker, messageIds) =>
        botQuestionNotices(runtime, taker, messageIds, async (sessionId) => {
          const latest = failedTurns.get(sessionId)
          if (!latest) {
            return null
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noticeWords reads only latestRequest.id and latestRequest.outcome.
          return {
            latestRequest: latest
          } as Awaited<ReturnType<NonNullable<Parameters<typeof botQuestionNotices>[3]>>>
        }),
      sessionParty: (sessionId) => `session:${sessionId}`,
      terminalParty: () => null
    })
    const stop = rec.start()
    return { rec, stop }
  }

  beforeEach(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host store stub so reachableSender verifies session senders.
    setStructuredAgentSessionHost({
      deps: { store: { getConversation: () => null, listConversations: () => [] } },
      publishBackgroundTasks: () => {}
    } as unknown as StructuredAgentSessionHost)
    mail = setupBotMail(harness)
    runningSessions = new Set()
    failedTurns = new Map()
    const started = startReconcilerFor(mail.db, mail.runtime)
    reconciler = started.rec
    stopReconciler = started.stop
    mail.runtime.questionReconciler = reconciler
  })

  const settle = async (rec = reconciler) => {
    // noteQuestionEdge delivers edges in a microtask before reconciler.request populates chains.
    await Promise.resolve()
    await rec.settled()
  }

  afterEach(async () => {
    stopReconciler()
    await settle()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Ranger asks Docs a question; Docs Home takes it in its journal turn. */
  async function askDocs(
    subject = 'Review design spec',
    fromChat = RANGER_THREAD
  ): Promise<string> {
    journals[fromChat] = [message('owner-ask')]
    const receipt = await mail.sent(fromChat, {
      to: 'bot:Docs',
      type: 'question',
      subject,
      body: 'Please check the layout.'
    })
    const questionId: string = receipt.message.id
    runningSessions.add(DOCS_CHAT)
    mail.db.markAsRead([questionId], sessionMailTaker(DOCS_CHAT))
    journals[DOCS_CHAT] = [
      message(`card-${questionId}`, {
        from: mailSource(`orca_session_id:${DOCS_CHAT}`, [questionId])
      })
    ]
    return questionId
  }

  const mailFor = (sessionId: string) =>
    mail.db.getAllMessagesForHandle(`orca_session_id:${sessionId}`, 50)

  it('hands off custody on self-forward so main chat turn-end fires no false fallback, and routes direct answer to asker', async () => {
    const qId = await askDocs('Check API contract')

    const fwd = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'handoff',
      subject: 'API contract check',
      body: 'Handle this question.'
    })
    const fId: string = fwd.message.id
    expect(isBotRequestForward(mail.db, fId)).toBe(true)
    expect(forwardedOriginalsOf(mail.db, [fId])).toEqual([qId])
    expect(getQuestionTaker(mail.db, qId)).toBeNull()

    // Main chat ends its turn immediately: Ranger gets NO "couldn't take it".
    runningSessions.delete(DOCS_CHAT)
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()
    expect(mailFor(RANGER_THREAD)).toEqual([])
    expect(mail.db.getBotRequestOutcome(qId)).toBeNull()

    // Forwarded mail payload and [Reply:] hint point directly at the original question id.
    const fwdMsg = mail.db.getMessageById(fId)!
    const payload = JSON.parse(fwdMsg.payload!)
    expect(payload.botRequest.from).toBe('Ranger')
    expect(payload.botRequest.answer).toContain(`--id ${qId}`)
    const banner = formatMessageBanner(fwdMsg, {
      followUp: chatReplyFollowUp(mail.runtime)(mail.db, fwdMsg, DOCS_REQUEST)
    })
    expect(banner).toContain(`[Reply: orca orchestration reply --id ${qId} --body '...']`)

    // Other chat takes the forward -> custody of original question moves to other chat.
    runningSessions.add(DOCS_REQUEST)
    mail.db.markAsRead([fId], sessionMailTaker(DOCS_REQUEST))
    expect(getQuestionTaker(mail.db, qId)).toBe(`session:${DOCS_REQUEST}`)

    // Other chat replies to the original question id -> Ranger gets the answer, Docs Home is not woken.
    await mail.reply(DOCS_REQUEST, { id: qId, body: 'API contract looks solid.' })
    runningSessions.delete(DOCS_REQUEST)
    reconciler.chatObserved(DOCS_REQUEST, false)
    await reconciler.settled()

    expect(mailFor(RANGER_THREAD)).toMatchObject([
      { body: 'API contract looks solid.', reply_to: qId }
    ])
    expect(mail.db.getBotRequestOutcome(qId)).toBe('answered')
    expect(mail.db.getBotRequestOutcome(fId)).toBe('answered')
    // Docs Home received only the original question, never a wake from the answer.
    expect(mailFor(DOCS_CHAT).map((m) => m.id)).toEqual([qId])
  })

  it('redirects a reply to the forward id to the single open original without waking main chat', async () => {
    const qId = await askDocs('Check migration plan')
    const fwd = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Migration plan'
    })
    const fId: string = fwd.message.id
    runningSessions.delete(DOCS_CHAT)
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()

    runningSessions.add(DOCS_THREAD)
    mail.db.markAsRead([fId], sessionMailTaker(DOCS_THREAD))

    // Other chat replies to the forward id instead of the original id.
    await mail.reply(DOCS_THREAD, { id: fId, body: 'Migration is additive.' })

    expect(mailFor(RANGER_THREAD)).toMatchObject([
      { body: 'Migration is additive.', reply_to: qId }
    ])
    expect(mail.db.getBotRequestOutcome(qId)).toBe('answered')
    expect(mail.db.getBotRequestOutcome(fId)).toBe('answered')
    expect(mailFor(DOCS_CHAT).map((m) => m.id)).toEqual([qId])
  })

  it('tells the original asker with the real failure reason when the other chat ends without answering', async () => {
    const qId = await askDocs('Verify edge case')
    const fwd = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Edge case'
    })
    const fId: string = fwd.message.id
    runningSessions.delete(DOCS_CHAT)
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()
    expect(mailFor(RANGER_THREAD)).toEqual([])

    // Other chat takes the forward, then fails its turn with a concrete error.
    runningSessions.add(DOCS_THREAD)
    mail.db.markAsRead([fId], sessionMailTaker(DOCS_THREAD))
    await settle()
    failedTurns.set(DOCS_THREAD, { id: 'req_fail_1', outcome: 'failure' })
    noteBotQuestionFailure(DOCS_THREAD, {
      requestId: 'req_fail_1',
      why: 'failed',
      reason: 'Provider returned HTTP 503'
    })
    runningSessions.delete(DOCS_THREAD)
    reconciler.chatObserved(DOCS_THREAD, false)
    await settle()

    const notices = mailFor(RANGER_THREAD)
    expect(notices).toHaveLength(1)
    expect(notices[0]!.body).toContain('Provider returned HTTP 503')
    expect(notices[0]!.body).toContain("couldn't take it")
    expect(mail.db.getBotRequestOutcome(qId)).toBe('unanswered')
    expect(mail.db.getBotRequestOutcome(fId)).toBe('unanswered')
    // Main chat is never woken for the failed forward.
    expect(mailFor(DOCS_CHAT).map((m) => m.id)).toEqual([qId])
  })

  it('tells the original asker at once when the forward is dropped unread (chat deleted or withdrawn)', async () => {
    const q1 = await askDocs('First drop check')
    const fwd1 = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Drop via delete'
    })
    const f1: string = fwd1.message.id

    await dropUnreadBotRequests(mail.runtime, 'docs', 'chat-deleted', DOCS_THREAD)
    await reconciler.settled()

    const notices1 = mailFor(RANGER_THREAD)
    expect(notices1).toHaveLength(1)
    expect(notices1[0]!.body).toContain('chat was deleted before it read your question')
    expect(mail.db.getBotRequestOutcome(q1)).toBe('dropped')
    expect(mail.db.getBotRequestOutcome(f1)).toBe('dropped')
    expect(mailFor(DOCS_CHAT).map((m) => m.id)).toEqual([q1])

    // Also verify person-withdrawn via retireStructuredMailSend.
    const q2 = await askDocs('Second drop check', RANGER_CHAT)
    const fwd2 = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Drop via withdraw'
    })
    const f2: string = fwd2.message.id
    const row = {
      mailbox_handle: `orca_session_id:${DOCS_THREAD}`,
      message_id: f2,
      session_id: DOCS_THREAD,
      operation_id: 'op_withdraw_1',
      minted_at_ms: FIXED_MS
    }
    mail.db.reserveStructuredMailSend(row)
    mail.db.retireStructuredMailSend(row, {
      read: true,
      taker: { kind: 'dropped', why: 'withdrawn' }
    })
    await settle()

    const notices2 = mailFor(RANGER_CHAT)
    expect(notices2).toHaveLength(1)
    expect(notices2[0]!.body).toContain('removed your question before Docs read it')
    expect(mail.db.getBotRequestOutcome(q2)).toBe('dropped')
  })

  it('survives restart both before and after the other chat takes the forward', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-self-forward-restart-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'orchestration.db')

    // Swap harness DB for a disk-backed DB so closing/reopening simulates a real restart.
    stopReconciler()
    const diskDb = new OrchestrationDb(dbPath)
    mail.runtime.setOrchestrationDb(diskDb)
    // Re-bind mail helper's runtime DB by wiring reconciler to diskDb.
    let active = startReconcilerFor(diskDb, mail.runtime)
    mail.runtime.questionReconciler = active.rec

    journals[RANGER_THREAD] = [message('owner-ask')]
    const q1: string = (
      await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'question',
        subject: 'Before-take restart'
      })
    ).message.id
    runningSessions.add(DOCS_CHAT)
    diskDb.markAsRead([q1], sessionMailTaker(DOCS_CHAT))
    journals[DOCS_CHAT] = [
      message('card-q1', { from: mailSource(`orca_session_id:${DOCS_CHAT}`, [q1]) })
    ]
    const f1: string = (
      await mail.sent(DOCS_CHAT, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Before-take forward'
      })
    ).message.id

    // Restart #1: BEFORE DOCS_THREAD reads f1.
    active.stop()
    diskDb.close()
    runningSessions.clear()

    const reopened1 = new OrchestrationDb(dbPath)
    mail.runtime.setOrchestrationDb(reopened1)
    active = startReconcilerFor(reopened1, mail.runtime)
    mail.runtime.questionReconciler = active.rec
    await active.rec.settled()

    // Still in transit: Ranger gets NO false fallback on restart.
    expect(reopened1.getAllMessagesForHandle(`orca_session_id:${RANGER_THREAD}`, 10)).toEqual([])
    expect(reopened1.getBotRequestOutcome(q1)).toBeNull()

    // DOCS_THREAD takes f1 after restart #1.
    runningSessions.add(DOCS_THREAD)
    reopened1.markAsRead([f1], sessionMailTaker(DOCS_THREAD))
    expect(getQuestionTaker(reopened1, q1)).toBe(`session:${DOCS_THREAD}`)

    // Restart #2: AFTER DOCS_THREAD took f1, and DOCS_THREAD is now dead/idle.
    active.stop()
    reopened1.close()
    runningSessions.clear()

    const reopened2 = new OrchestrationDb(dbPath)
    mail.runtime.setOrchestrationDb(reopened2)
    active = startReconcilerFor(reopened2, mail.runtime)
    mail.runtime.questionReconciler = active.rec
    await active.rec.settled()

    const notices = reopened2.getAllMessagesForHandle(`orca_session_id:${RANGER_THREAD}`, 10)
    expect(notices).toHaveLength(1)
    expect(notices[0]!.body).toContain("couldn't take it")
    expect(reopened2.getBotRequestOutcome(q1)).toBe('unanswered')
    active.stop()
    reopened2.close()
  })

  it('supports --for for two questions, selective forwarding of one, and refuses to guess with 2+ open when --for is omitted', async () => {
    journals[RANGER_THREAD] = [message('ask-1')]
    const q1: string = (
      await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', subject: 'Question one' })
    ).message.id
    journals[RANGER_CHAT] = [message('ask-2')]
    const q2: string = (
      await mail.sent(RANGER_CHAT, { to: 'bot:Docs', type: 'question', subject: 'Question two' })
    ).message.id

    runningSessions.add(DOCS_CHAT)
    mail.db.markAsRead([q1, q2], sessionMailTaker(DOCS_CHAT))
    journals[DOCS_CHAT] = [
      message('burst', { from: mailSource(`orca_session_id:${DOCS_CHAT}`, [q1, q2]) })
    ]

    // 1. Omitting --for with 2 open questions: nothing is guessed; receipt names both.
    const unlinked = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Handle work'
    })
    expect(unlinked.openQuestion).toContain(q1)
    expect(unlinked.openQuestion).toContain(q2)
    expect(unlinked.next).toContain(q1)
    expect(unlinked.next).toContain(q2)
    expect(isBotRequestForward(mail.db, unlinked.message.id)).toBe(false)
    expect(getQuestionTaker(mail.db, q1)).toBe(`session:${DOCS_CHAT}`)
    expect(getQuestionTaker(mail.db, q2)).toBe(`session:${DOCS_CHAT}`)

    // 2. Retrying the SAME subject WITH --for [q1, q2] succeeds (not blocked as duplicate).
    const both = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Handle work',
      forQuestion: [q1, q2]
    })
    const fBoth: string = both.message.id
    expect(both.forQuestions).toEqual([
      { question: q1, linked: true },
      { question: q2, linked: true }
    ])
    expect(forwardedOriginalsOf(mail.db, [fBoth])).toEqual([q1, q2])

    // Replying to fBoth while BOTH are open is refused and lists both IDs.
    runningSessions.add(DOCS_THREAD)
    mail.db.markAsRead([fBoth], sessionMailTaker(DOCS_THREAD))
    await expect(mail.reply(DOCS_THREAD, { id: fBoth, body: 'Ambiguous' })).rejects.toThrow(
      new RegExp(`${q1}.*${q2}|${q2}.*${q1}`)
    )

    // Answering q1 directly leaves q2 open; replying to fBoth now redirects to q2!
    await mail.reply(DOCS_THREAD, { id: q1, body: 'Answer one' })
    expect(mail.db.getBotRequestOutcome(q1)).toBe('answered')
    expect(mail.db.getBotRequestOutcome(fBoth)).toBeNull()

    await mail.reply(DOCS_THREAD, { id: fBoth, body: 'Answer two' })
    expect(mailFor(RANGER_THREAD)).toMatchObject([{ body: 'Answer one', reply_to: q1 }])
    expect(mailFor(RANGER_CHAT)).toMatchObject([{ body: 'Answer two', reply_to: q2 }])
    expect(mail.db.getBotRequestOutcome(q2)).toBe('answered')
    expect(mail.db.getBotRequestOutcome(fBoth)).toBe('answered')

    // 3. Two new questions, forwarding ONLY one (--for q3): q4 still settles on main chat end.
    const q3: string = (
      await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', subject: 'Forward me' })
    ).message.id
    const q4: string = (
      await mail.sent(RANGER_CHAT, { to: 'bot:Docs', type: 'question', subject: 'Keep me' })
    ).message.id
    mail.db.markAsRead([q3, q4], sessionMailTaker(DOCS_CHAT))
    journals[DOCS_CHAT] = [
      message('burst-2', { from: mailSource(`orca_session_id:${DOCS_CHAT}`, [q3, q4]) })
    ]
    await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Only q3',
      forQuestion: q3
    })

    runningSessions.delete(DOCS_CHAT)
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()

    expect(mail.db.getBotRequestOutcome(q3)).toBeNull()
    expect(mail.db.getBotRequestOutcome(q4)).toBe('unanswered')
    expect(mailFor(RANGER_CHAT)[0]?.body).toContain("couldn't take it")
  })

  it('links worker-start --for <original> from the other chat after custody transfers and even before forward retirement', async () => {
    const q1 = await askDocs('Delegate to worker after take')
    const f1: string = (
      await mail.sent(DOCS_CHAT, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Worker job 1'
      })
    ).message.id
    mail.db.markAsRead([f1], sessionMailTaker(DOCS_THREAD))

    // Custody is now on DOCS_THREAD -> linkWorkerToQuestion succeeds (no "taken by someone else").
    expect(linkWorkerToQuestion(mail.db, q1, caller(DOCS_THREAD), false)).toEqual({
      question: q1,
      linked: true
    })
    // Main chat no longer owns q1.
    expect(linkWorkerToQuestion(mail.db, q1, caller(DOCS_CHAT), false)).toMatchObject({
      question: q1,
      linked: false,
      why: expect.stringContaining('taken by someone else')
    })

    // Pre-retirement race on other chat: f2 is still unread in DOCS_THREAD's mailbox.
    const q2 = await askDocs('Delegate to worker before retire')
    await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      subject: 'Worker job 2'
    })
    const preRetire = linkWorkerToQuestion(mail.db, q2, caller(DOCS_THREAD), false)
    expect(preRetire.linked).toBe(true)
    if (preRetire.linked && preRetire.take) {
      expect(preRetire.take(true)).toEqual({ question: q2, linked: true })
    }
    expect(getQuestionTaker(mail.db, q2)).toBe(`session:${DOCS_THREAD}`)
  })

  it('ordering invariant: late retirement of the original on main chat after forward never re-stamps main chat', async () => {
    // Question steered into DOCS_CHAT with an in-flight structured_mail_sends row (read = 0, taken_by = NULL).
    journals[RANGER_THREAD] = [message('owner-ask')]
    const qId: string = (
      await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'question',
        subject: 'Steered mid-turn'
      })
    ).message.id
    const row = {
      mailbox_handle: `orca_session_id:${DOCS_CHAT}`,
      message_id: qId,
      session_id: DOCS_CHAT,
      operation_id: 'op_steer_home',
      minted_at_ms: FIXED_MS
    }
    mail.db.reserveStructuredMailSend(row)
    runningSessions.add(DOCS_CHAT)
    journals[DOCS_CHAT] = [
      message('steered-card', { from: mailSource(`orca_session_id:${DOCS_CHAT}`, [qId]) })
    ]

    // Main chat forwards qId BEFORE retireStructuredMailSend runs on main chat.
    const fId: string = (
      await mail.sent(DOCS_CHAT, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Forwarded before retire'
      })
    ).message.id
    expect(mail.db.getMessageById(qId)?.read).toBe(1)
    expect(getQuestionTaker(mail.db, qId)).toBeNull()

    // Late retirement arrives on main chat -> must NOT re-stamp DOCS_CHAT.
    mail.db.retireStructuredMailSend(row, { read: true, taker: sessionMailTaker(DOCS_CHAT) })
    expect(getQuestionTaker(mail.db, qId)).toBeNull()
    expect(
      mail.db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(qId)
    ).toEqual({ awaiting: null })

    // Main chat ends its turn -> Ranger gets NO fallback.
    runningSessions.delete(DOCS_CHAT)
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()
    expect(mailFor(RANGER_THREAD)).toEqual([])

    // Other chat takes the forward -> custody transfers cleanly to DOCS_THREAD.
    mail.db.markAsRead([fId], sessionMailTaker(DOCS_THREAD))
    expect(getQuestionTaker(mail.db, qId)).toBe(`session:${DOCS_THREAD}`)
  })

  it('does not silently cancel an unread forward when the original question is answered first', async () => {
    const qId = await askDocs('Check release checklist')
    const fId: string = (
      await mail.sent(DOCS_CHAT, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Side job while question open'
      })
    ).message.id
    expect(mail.db.getMessageById(fId)?.read).toBe(0)

    // Main chat answers the original itself while the forward is still unread/queued.
    await mail.reply(DOCS_CHAT, { id: qId, body: 'Answered directly from main chat.' })

    // Forward outcome settles, but the forward stays unread so the other chat still receives it.
    expect(mail.db.getBotRequestOutcome(qId)).toBe('answered')
    expect(mail.db.getBotRequestOutcome(fId)).toBe('answered')
    expect(mail.db.getMessageById(fId)?.read).toBe(0)
    expect(mail.db.getUnreadMessages(`orca_session_id:${DOCS_THREAD}`).map((m) => m.id)).toContain(
      fId
    )
  })

  it('second-hop ordering invariant: re-forwarding marks the prior forward read so its late retirement cannot re-stamp the middle chat', async () => {
    const qId = await askDocs('Three-hop handoff')
    const f1: string = (
      await mail.sent(DOCS_CHAT, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Hop 1'
      })
    ).message.id

    // Hop 1 is in flight on DOCS_THREAD (read = 0, taken_by = NULL on qId).
    const row1 = {
      mailbox_handle: `orca_session_id:${DOCS_THREAD}`,
      message_id: f1,
      session_id: DOCS_THREAD,
      operation_id: 'op_hop1_steer',
      minted_at_ms: FIXED_MS
    }
    mail.db.reserveStructuredMailSend(row1)
    runningSessions.add(DOCS_THREAD)
    journals[DOCS_THREAD] = [
      message('hop1-card', { from: mailSource(`orca_session_id:${DOCS_THREAD}`, [f1]) })
    ]

    // DOCS_THREAD re-forwards to DOCS_REQUEST BEFORE retireStructuredMailSend runs for f1.
    const f2: string = (
      await mail.sent(DOCS_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_REQUEST,
        type: 'handoff',
        subject: 'Hop 2'
      })
    ).message.id
    expect(mail.db.getMessageById(f1)?.read).toBe(1)
    expect(getQuestionTaker(mail.db, qId)).toBeNull()

    // Late retirement of f1 on DOCS_THREAD must NOT re-stamp DOCS_THREAD onto qId.
    mail.db.retireStructuredMailSend(row1, { read: true, taker: sessionMailTaker(DOCS_THREAD) })
    expect(getQuestionTaker(mail.db, qId)).toBeNull()

    // DOCS_REQUEST takes f2 -> custody transfers cleanly to DOCS_REQUEST.
    mail.db.markAsRead([f2], sessionMailTaker(DOCS_REQUEST))
    expect(getQuestionTaker(mail.db, qId)).toBe(`session:${DOCS_REQUEST}`)
  })
})
