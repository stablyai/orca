import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { sessionMailTaker } from '../../db/messages/mail-taker'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { QuestionReconciler } from './question-reconciler'
import type { QuestionPartyReads } from './question-party-facts'
import { botQuestionNotices } from '../../../rpc/methods/orchestration/messaging/bot-question-notices'
import { answersRequest } from '../../../rpc/methods/orchestration/messaging/bot-request-record'
import { botAnswerPayload } from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import {
  botRequestPayload,
  type BotRequestRecord
} from '../../../../bots/requests/bot-request-view'
import type { StructuredAgentSessionStatusState } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { formatMessageBanner } from '../formatting/message-formatting'

const ASKER_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000201')
const HOME_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000202')
const OTHER_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000203')
const CHARLIE_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000204')
const HOME_MAILBOX = `orca_session_id:${HOME_SESSION}`
const OTHER_MAILBOX = `orca_session_id:${OTHER_SESSION}`
const CHARLIE_MAILBOX = `orca_session_id:${CHARLIE_SESSION}`
const BRAVO_OTHER_CHAT = { botId: 'agent_bravo', name: 'Bravo', mailbox: OTHER_MAILBOX }
const CHARLIE = { botId: 'agent_charlie', name: 'Charlie', mailbox: CHARLIE_MAILBOX }

const AWAITING_OWNER: StructuredAgentSessionStatusState = {
  summary: { status: 'attention', latestPrompt: 'q' },
  latestRequest: {
    kind: 'turn',
    id: 'turn-1',
    turnState: 'running',
    outcome: null,
    settledAt: undefined
  },
  owesWork: true,
  pendingPromptIds: ['prompt-1']
}

class Harness {
  dir = mkdtempSync(path.join(tmpdir(), 'passed-on-question-'))
  file = path.join(this.dir, 'orchestration.db')
  db = new OrchestrationDb(this.file)
  askerRunId: string
  homeRunId: string
  running = new Set<string>()
  awaitingOwner = new Set<string>()
  slowChatReads = new Set<string>()
  receiving = new Set<string>([HOME_SESSION, OTHER_SESSION, CHARLIE_SESSION])
  deletedBots = new Set<string>()
  reconciler!: QuestionReconciler
  stop: () => void = () => undefined

  constructor() {
    this.askerRunId = this.db.createRun({
      objective: 'ask',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ASKER_SESSION
    }).id
    this.homeRunId = this.db.createRun({
      objective: 'home',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME_SESSION
    }).id
    this.startReconciler()
  }

  get askerMailbox(): string {
    return `run:${this.askerRunId}`
  }

  get homeRunMailbox(): string {
    return `run:${this.homeRunId}`
  }

  private runtime() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botQuestionNotices and tellSender read only these runtime members on local run routing.
    return {
      getOrchestrationDb: () => this.db,
      bots: { list: () => [] },
      getLiveTerminalPaneKey: () => null,
      ensureStructuredAgentSessionHost: async () => {},
      notifyMessageArrived: () => {}
    } as never
  }

  startReconciler(): void {
    const reads: QuestionPartyReads = {
      liveSession: (root) => root,
      chatRunning: async (sessionId) => this.running.has(sessionId),
      chatReceiving: (mailbox) => {
        const sessionId = mailbox.startsWith('orca_session_id:')
          ? mailbox.slice('orca_session_id:'.length)
          : mailbox === this.homeRunMailbox
            ? HOME_SESSION
            : null
        return sessionId && this.receiving.has(sessionId) ? sessionId : null
      },
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false,
      botDeleted: (botId) => this.deletedBots.has(botId)
    }
    this.reconciler = new QuestionReconciler(this.db, {
      reads,
      notices: (taker, messageIds) =>
        botQuestionNotices(this.runtime(), taker, messageIds, async (sessionId) => {
          for (let i = 0; this.slowChatReads.has(sessionId) && i < 60; i++) {
            await Promise.resolve()
          }
          return this.awaitingOwner.has(sessionId) ? AWAITING_OWNER : null
        }),
      sessionParty: (sessionId) => `session:${sessionId}`,
      terminalParty: () => null
    })
    this.stop = this.reconciler.start()
  }

  restart(): void {
    this.stop()
    this.db.close()
    this.db = new OrchestrationDb(this.file)
    this.startReconciler()
  }

  async quiesce(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await this.reconciler.settled()
    }
  }

  setRunning(sessionId: string, active: boolean): void {
    if (active) {
      this.running.add(sessionId)
    } else {
      this.running.delete(sessionId)
    }
    this.reconciler.chatObserved(sessionId, active)
  }

  askQuestion(subject = 'Review draft', purpose: 'question' | 'handoff' = 'question'): string {
    const record: BotRequestRecord = {
      fromBotId: 'agent_alpha',
      fromBotName: 'Alpha',
      toBotId: 'agent_bravo',
      toBotName: 'Bravo',
      purpose,
      depth: 1,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null
    }
    const admitted = this.db.admitBotRequest({
      rootKey: `root:${subject}`,
      fromBotId: 'agent_alpha',
      toBotId: 'agent_bravo',
      purpose,
      depth: 1,
      record: JSON.stringify(record),
      message: {
        from: this.askerMailbox,
        to: HOME_MAILBOX,
        subject,
        body: 'Please review this.',
        type: purpose,
        runId: this.askerRunId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`question not admitted: ${admitted.kind}`)
    }
    return admitted.message.id
  }

  /** Home takes Q, passes it on to Bravo's other chat or another bot (recording answersRequest), and ends its turn. */
  async passOnAndEndHome(
    questionId: string,
    purpose: 'handoff' | 'question' = 'handoff',
    from: string = HOME_MAILBOX,
    to = BRAVO_OTHER_CHAT
  ): Promise<string> {
    this.setRunning(HOME_SESSION, true)
    this.db.markAsRead([questionId], sessionMailTaker(HOME_SESSION))
    await this.quiesce()

    const linked = answersRequest(this.db, {
      worker: undefined,
      turn: {
        rootItemId: null,
        askers: [{ kind: 'owner' }],
        askedBy: [{ kind: 'owner' }],
        request: null,
        actingOnRequestId: questionId,
        requestIds: [questionId],
        wokenAt: null
      }
    })
    const record: BotRequestRecord = {
      fromBotId: 'agent_bravo',
      fromBotName: 'Bravo',
      toBotId: to.botId,
      toBotName: to.name,
      purpose,
      depth: 2,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null,
      ...linked
    }
    const forwardId = `msg_pass_${questionId}`
    const admitted = this.db.admitBotRequest({
      rootKey: `root:${questionId}`,
      fromBotId: 'agent_bravo',
      toBotId: to.botId,
      purpose,
      depth: 2,
      record: JSON.stringify(record),
      message: {
        id: forwardId,
        from,
        to: to.mailbox,
        subject: 'Forwarded review',
        body: 'Handle this in the dedicated chat.',
        type: purpose,
        ...(from === this.homeRunMailbox ? { runId: this.homeRunId } : {}),
        payload: botRequestPayload(record, forwardId, from),
        orcaAuthored: 'bot-request' as const
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`pass-on not admitted: ${admitted.kind}`)
    }
    this.setRunning(HOME_SESSION, false)
    await this.quiesce()
    return admitted.message.id
  }

  answerQuestionFromOther(questionId: string, body: string): void {
    const original = this.db.getMessageById(questionId)!
    this.db.insertMessage({
      from: OTHER_MAILBOX,
      to: this.askerMailbox,
      subject: `Re: ${original.subject}`,
      body,
      threadId: original.thread_id ?? original.id,
      replyTo: original.id,
      runId: this.askerRunId,
      payload: botAnswerPayload(this.db, original)
    })
    this.db.markAsRead([original.id], { kind: 'reply' })
  }

  askerMessages() {
    return this.db.getAllMessages(this.askerMailbox)
  }

  homeMessages() {
    return this.db.getAllMessages(this.homeRunMailbox)
  }

  dispose(): void {
    this.stop()
    this.db.close()
    rmSync(this.dir, { recursive: true, force: true })
  }
}

describe('question passed to another chat of the same agent', () => {
  let harness: Harness

  beforeEach(() => {
    harness = new Harness()
  })
  afterEach(() => {
    harness.dispose()
  })

  it('holds the question when Home ends its turn and directs replies to the handoff', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)

    expect(harness.askerMessages()).toEqual([])
    expect(harness.db.getBotRequestOutcome(questionId)).toBeNull()

    const forward = harness.db.getMessageById(forwardId)!
    const banner = formatMessageBanner(forward, { peerMail: harness.db })
    expect(banner).toContain(
      `[Reply: orca orchestration reply --id ${forwardId} --from ${OTHER_MAILBOX} --body '...']`
    )
    expect(forward.payload).toContain(`orca orchestration reply --id ${forwardId}`)
  })

  it('keeps the reply hint on the forwarded mail for side questions and original handoffs', async () => {
    const questionId = harness.askQuestion('Question with side ask')
    const sideQuestionId = await harness.passOnAndEndHome(questionId, 'question')
    const sideBanner = formatMessageBanner(harness.db.getMessageById(sideQuestionId)!, {
      peerMail: harness.db
    })
    expect(sideBanner).toContain(`--id ${sideQuestionId}`)
    expect(sideBanner).not.toContain(`--id ${questionId}`)

    const handoffId = harness.askQuestion('Original handoff', 'handoff')
    const forwardedHandoffId = await harness.passOnAndEndHome(handoffId, 'handoff')
    const handoffBanner = formatMessageBanner(harness.db.getMessageById(forwardedHandoffId)!, {
      peerMail: harness.db
    })
    expect(handoffBanner).toContain(`--id ${forwardedHandoffId}`)
    expect(handoffBanner).not.toContain(`--id ${handoffId}`)
  })

  it('settles a question-purpose pass-on when the other chat answers Q so Home gets no false fallback', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId, 'question', harness.homeRunMailbox)

    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, true)
    harness.db.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
    await harness.quiesce()

    harness.answerQuestionFromOther(questionId, 'Reviewed and approved.')
    harness.setRunning(OTHER_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('answered')
    expect(harness.db.getBotRequestOutcome(forwardId)).toBe('answered')
    expect(harness.homeMessages()).toEqual([])
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toBe('Reviewed and approved.')
  })

  it('delivers only the answer to the asker when the other chat answers Q', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)

    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, true)
    harness.db.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
    await harness.quiesce()

    harness.answerQuestionFromOther(questionId, 'Reviewed and approved.')
    harness.setRunning(OTHER_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('answered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toBe('Reviewed and approved.')
    expect(inbox[0]?.reply_to).toBe(questionId)
  })

  it('sends the fallback to the asker once the other chat ends without answering', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)

    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, true)
    harness.db.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toContain("couldn't take it")
  })

  it('tells the asker when the passed-on mail is dropped unread', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)

    expect(harness.askerMessages()).toEqual([])

    // Even if the other chat is busy on unrelated work, dropping the pass-on ends the hold.
    harness.setRunning(OTHER_SESSION, true)
    harness.db.recordBotRequestOutcome(forwardId, 'dropped')
    harness.db.markAsRead([forwardId], { kind: 'dropped', why: 'chat-deleted' })
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toContain("couldn't take it")
  })

  it('survives a restart while the other chat holds the pass-on unread, then decides once it runs', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)
    expect(harness.askerMessages()).toEqual([])

    harness.restart()
    await harness.quiesce()

    expect(harness.askerMessages()).toEqual([])
    expect(harness.db.getBotRequestOutcome(questionId)).toBeNull()

    harness.setRunning(OTHER_SESSION, true)
    harness.db.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toContain("couldn't take it")
  })
})

describe('question whose taker asked another bot to answer it', () => {
  let harness: Harness

  beforeEach(() => {
    harness = new Harness()
  })
  afterEach(() => {
    harness.dispose()
  })

  async function askCharlieAndEndHome(
    purpose: 'handoff' | 'question' = 'question'
  ): Promise<{ questionId: string; childId: string }> {
    const questionId = harness.askQuestion()
    const childId = await harness.passOnAndEndHome(
      questionId,
      purpose,
      harness.homeRunMailbox,
      CHARLIE
    )
    harness.setRunning(CHARLIE_SESSION, true)
    harness.db.markAsRead([childId], sessionMailTaker(CHARLIE_SESSION))
    await harness.quiesce()
    return { questionId, childId }
  }

  it('holds the question until the other bot settles its own, then tells the asker once', async () => {
    const { questionId, childId } = await askCharlieAndEndHome()
    const task = harness.db.createTask({ spec: 'review', runId: harness.homeRunId })
    const worker = createRootDispatch(harness.db, task.id, 'term_worker')
    harness.db.db
      .prepare(
        'UPDATE dispatch_contexts SET for_message_id = ?, assignee_orca_session_id = ? WHERE id = ?'
      )
      .run(childId, OTHER_SESSION, worker.id)
    harness.setRunning(OTHER_SESSION, true)

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])
    expect(harness.homeMessages()).toEqual([])

    // A sender that is gone gets the outcome without mail, so nothing else wakes Home.
    harness.db.recordBotRequestOutcome(childId, 'unanswered')
    await harness.quiesce()
    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it('holds the question while a handoff that already posted its answer still runs', async () => {
    const { childId } = await askCharlieAndEndHome('handoff')

    harness.db.recordBotRequestOutcome(childId, 'posted')
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it('stops holding once the taker heard that the other bot waits on its owner', async () => {
    const { childId } = await askCharlieAndEndHome()

    harness.awaitingOwner.add(CHARLIE_SESSION)
    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.db.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.homeMessages()).toHaveLength(1)
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(HOME_SESSION, true)
    harness.db.markAsRead(
      harness.homeMessages().map(({ id }) => id),
      sessionMailTaker(HOME_SESSION)
    )
    harness.setRunning(HOME_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it('tells the asker when a taker that takes no mail decided before the other bot waited on its owner', async () => {
    const { childId } = await askCharlieAndEndHome()

    harness.receiving.delete(HOME_SESSION)
    harness.slowChatReads.add(CHARLIE_SESSION)
    harness.awaitingOwner.add(CHARLIE_SESSION)
    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it("tells the asker once the taker's bot is deleted while the other bot still runs", async () => {
    const { childId } = await askCharlieAndEndHome()
    expect(harness.askerMessages()).toEqual([])

    harness.receiving.delete(HOME_SESSION)
    harness.deletedBots.add('agent_bravo')
    harness.reconciler.decideAll()
    await harness.quiesce()
    expect(harness.db.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.askerMessages()).toHaveLength(1)

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it("wakes only the taker when the other bot ends without answering the taker's question", async () => {
    const { questionId, childId } = await askCharlieAndEndHome()

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()

    expect(harness.db.getBotRequestOutcome(childId)).toBe('unanswered')
    expect(harness.homeMessages()).toHaveLength(1)
    expect(harness.db.getBotRequestOutcome(questionId)).toBeNull()
    expect(harness.askerMessages()).toEqual([])
  })

  it("keeps the other bot's question open when the taker answers first", async () => {
    const { questionId, childId } = await askCharlieAndEndHome()

    botAnswerPayload(harness.db, harness.db.getMessageById(questionId)!)

    expect(harness.db.getBotRequestOutcome(questionId)).toBe('answered')
    expect(harness.db.getBotRequestOutcome(childId)).toBeNull()
  })
})
