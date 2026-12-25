import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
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

const ASKER_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000201')
const HOME_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000202')
const OTHER_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000203')
const HOME_MAILBOX = `orca_session_id:${HOME_SESSION}`
const OTHER_MAILBOX = `orca_session_id:${OTHER_SESSION}`

class Harness {
  dir = mkdtempSync(path.join(tmpdir(), 'passed-on-question-'))
  file = path.join(this.dir, 'orchestration.db')
  db = new OrchestrationDb(this.file)
  askerRunId: string
  homeRunId: string
  running = new Set<string>()
  receiving = new Set<string>([HOME_SESSION, OTHER_SESSION])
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
          : null
        return sessionId && this.receiving.has(sessionId) ? sessionId : null
      },
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    }
    this.reconciler = new QuestionReconciler(this.db, {
      reads,
      notices: (taker, messageIds) => botQuestionNotices(this.runtime(), taker, messageIds),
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
    const admitted = this.db.botRequests.admitBotRequest({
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

  /** Home takes Q, passes it on to Bravo's other chat (recording answersRequest), and ends its turn. */
  async passOnAndEndHome(
    questionId: string,
    purpose: 'handoff' | 'question' = 'handoff',
    from: string = HOME_MAILBOX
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
      toBotId: 'agent_bravo',
      toBotName: 'Bravo',
      purpose,
      depth: 2,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null,
      ...linked
    }
    const forwardId = `msg_pass_${questionId}`
    const admitted = this.db.botRequests.admitBotRequest({
      rootKey: `root:${questionId}`,
      fromBotId: 'agent_bravo',
      toBotId: 'agent_bravo',
      purpose,
      depth: 2,
      record: JSON.stringify(record),
      message: {
        id: forwardId,
        from,
        to: OTHER_MAILBOX,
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

    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBe('answered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toBe('Reviewed and approved.')
    expect(inbox[0]?.reply_to).toBe(questionId)
  })

  it('survives a restart while the other chat holds the pass-on unread, then decides once it runs', async () => {
    const questionId = harness.askQuestion()
    const forwardId = await harness.passOnAndEndHome(questionId)
    expect(harness.askerMessages()).toEqual([])

    harness.restart()
    await harness.quiesce()

    expect(harness.askerMessages()).toEqual([])
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBeNull()

    harness.setRunning(OTHER_SESSION, true)
    harness.db.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(OTHER_SESSION, false)
    await harness.quiesce()

    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBe('unanswered')
    const inbox = harness.askerMessages()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.body).toContain("couldn't take it")
  })
})
