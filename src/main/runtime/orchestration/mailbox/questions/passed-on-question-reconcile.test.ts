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
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { QuestionReconciler } from './question-reconciler'
import type { QuestionPartyReads } from './question-party-facts'
import { botQuestionNotices } from '../../../rpc/methods/orchestration/messaging/bot-question-notices'
import { readBotLimitStop } from '../../../../bots/chats/bot-chat-limit-stop'
import { trackBotTurnFailure } from '../../../../bots/requests/bot-turn-failure-reports'
import { answersRequest } from '../../../rpc/methods/orchestration/messaging/bot-request-record'
import {
  botAnswerPayload,
  settleBotRequestFailure
} from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  botRequestPayload,
  type BotRequestRecord
} from '../../../../bots/requests/bot-request-view'
import type { StructuredAgentSessionStatusState } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'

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

const FAILED: StructuredAgentSessionStatusState = {
  summary: { status: 'idle', latestPrompt: 'q' },
  latestRequest: {
    kind: 'turn',
    id: 'turn-1',
    turnState: 'completed',
    outcome: 'failure',
    settledAt: undefined
  },
  owesWork: false,
  pendingPromptIds: []
}

type Plan = { state: string } | undefined

/** What a chat's mail admission reads of `limited`, stopped at its usage limit with this plan. */
const limitedHost = (limited: string, plan: () => Plan, settingOn = () => true) => ({
  deps: {
    store: {
      listRecords: () => [],
      getRecord: () => undefined,
      listConversations: () => [],
      getConversation: () => ({ location: { workspaceId: folderWorkspaceKey('home') } })
    },
    usageLimitAutoContinue: { isEnabled: settingOn }
  },
  reads: { currentWorkAtRest: async () => undefined },
  conversation: async (sessionId: string) => ({
    journal: {
      queuedMessages: { pauses: async () => (sessionId === limited ? [{ reason: 'failed' }] : []) },
      reads: { usageLimitCut: async () => ({}) }
    }
  }),
  usageLimitContinue: { readState: plan }
})

class Harness {
  dir = mkdtempSync(path.join(tmpdir(), 'passed-on-question-'))
  file = path.join(this.dir, 'orchestration.db')
  db = new OrchestrationDb(this.file)
  askerRunId: string
  homeRunId: string
  running = new Set<string>()
  awaitingOwner = new Set<string>()
  failed = new Set<string>()
  paused = false
  slowChatReads = new Set<string>()
  receiving = new Set<string>([HOME_SESSION, OTHER_SESSION, CHARLIE_SESSION])
  deletedBots = new Set<string>()
  reconciler!: QuestionReconciler
  stop: () => void = () => undefined

  constructor() {
    this.askerRunId = this.db.runs.createRun({
      objective: 'ask',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ASKER_SESSION
    }).id
    this.homeRunId = this.db.runs.createRun({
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

  runtime() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botQuestionNotices and tellSender read only these runtime members on local run routing.
    return {
      parts: {
        bots: {
          records: {
            list: () => [{ id: 'agent_bravo', folderWorkspaceId: 'home', paused: this.paused }]
          },
          lookAround: { botOfLook: () => 'agent_bravo' },
          questionReconciler: this.reconciler
        },
        records: { getLiveTerminalPaneKey: () => null },
        orchestration: { getOrchestrationDb: () => this.db },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        mail: { notifyMessageArrived: () => {} }
      }
    } as never
  }

  startReconciler(): void {
    const reads: QuestionPartyReads = {
      liveSession: (root) => root,
      chatRunning: async (sessionId) =>
        this.running.has(sessionId) || (this.failed.has(sessionId) ? null : false),
      chatReceiving: (mailbox) => {
        const sessionId = mailbox.startsWith('orca_session_id:')
          ? mailbox.slice('orca_session_id:'.length)
          : mailbox === this.homeRunMailbox
            ? HOME_SESSION
            : null
        return sessionId && this.receiving.has(sessionId) ? sessionId : null
      },
      chatHandingOver: () => false,
      limitStop: (sessionId) => readBotLimitStop(this.runtime(), sessionId),
      terminal: () => null,
      terminalHandingOver: () => false,
      botDeleted: (botId) => this.deletedBots.has(botId)
    }
    this.reconciler = new QuestionReconciler(this.db, {
      readable: () => true,
      reads,
      notices: (taker, messageIds) =>
        botQuestionNotices(this.runtime(), taker, messageIds, async (sessionId) => {
          for (let i = 0; this.slowChatReads.has(sessionId) && i < 60; i++) {
            await Promise.resolve()
          }
          if (this.failed.has(sessionId)) {
            return FAILED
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

  /** Home takes Q, passes it on to Bravo's other chat or another bot (recording answersRequest), and ends its turn. */
  async passOnAndEndHome(
    questionId: string,
    purpose: 'handoff' | 'question' = 'handoff',
    from: string = HOME_MAILBOX,
    to = BRAVO_OTHER_CHAT
  ): Promise<string> {
    this.setRunning(HOME_SESSION, true)
    this.db.inbox.markAsRead([questionId], sessionMailTaker(HOME_SESSION))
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
    const admitted = this.db.botRequests.admitBotRequest({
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
    const original = this.db.inbox.getMessageById(questionId)!
    this.db.messages.insertMessage({
      from: OTHER_MAILBOX,
      to: this.askerMailbox,
      subject: `Re: ${original.subject}`,
      body,
      threadId: original.thread_id ?? original.id,
      replyTo: original.id,
      runId: this.askerRunId,
      payload: botAnswerPayload(this.db, original)
    })
    this.db.inbox.markAsRead([original.id], { kind: 'reply' })
  }

  askerMessages() {
    return this.db.inbox.getAllMessages(this.askerMailbox)
  }

  homeMessages() {
    return this.db.inbox.getAllMessages(this.homeRunMailbox)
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
    harness.db.inbox.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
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
    harness.db.inbox.markAsRead([forwardId], sessionMailTaker(OTHER_SESSION))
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
    harness.db.inbox.markAsRead([childId], sessionMailTaker(CHARLIE_SESSION))
    await harness.quiesce()
    return { questionId, childId }
  }

  it('holds the question until the other bot settles its own, then tells the asker once', async () => {
    const { questionId, childId } = await askCharlieAndEndHome()
    const task = harness.db.tasks.createTask({ spec: 'review', runId: harness.homeRunId })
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
    harness.db.botRequestOutcomes.recordBotRequestOutcome(childId, 'unanswered')
    await harness.quiesce()
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBe('unanswered')
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it('holds the question while a handoff that already posted its answer still runs', async () => {
    const { childId } = await askCharlieAndEndHome('handoff')

    harness.db.botRequestOutcomes.recordBotRequestOutcome(childId, 'posted')
    await harness.quiesce()
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it('holds the question while Orca continues the other bot from its usage limit', async () => {
    const { questionId } = await askCharlieAndEndHome('handoff')
    let state = 'scheduled'
    const host = limitedHost(CHARLIE_SESSION, () => ({ state }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a limited chat's plan is read from only this.
    setStructuredAgentSessionHost(host as never)
    try {
      harness.failed.add(CHARLIE_SESSION)
      harness.setRunning(CHARLIE_SESSION, false)
      await harness.quiesce()
      expect(harness.askerMessages()).toEqual([])

      state = 'cancelled'
      harness.reconciler.decideAll()
      await harness.quiesce()
      expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBe('unanswered')
      expect(harness.askerMessages()).toHaveLength(1)
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('stops holding once the taker heard that the other bot waits on its owner', async () => {
    const { childId } = await askCharlieAndEndHome()

    harness.awaitingOwner.add(CHARLIE_SESSION)
    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.homeMessages()).toHaveLength(1)
    expect(harness.askerMessages()).toEqual([])

    harness.setRunning(HOME_SESSION, true)
    harness.db.inbox.markAsRead(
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

    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it("tells the asker once the taker's bot is deleted while the other bot still runs", async () => {
    const { childId } = await askCharlieAndEndHome()
    expect(harness.askerMessages()).toEqual([])

    harness.receiving.delete(HOME_SESSION)
    harness.deletedBots.add('agent_bravo')
    harness.reconciler.decideAll()
    await harness.quiesce()
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(childId)).toBeNull()
    expect(harness.askerMessages()).toHaveLength(1)

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()
    expect(harness.askerMessages()).toHaveLength(1)
  })

  it("wakes only the taker when the other bot ends without answering the taker's question", async () => {
    const { questionId, childId } = await askCharlieAndEndHome()

    harness.setRunning(CHARLIE_SESSION, false)
    await harness.quiesce()

    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(childId)).toBe('unanswered')
    expect(harness.homeMessages()).toHaveLength(1)
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBeNull()
    expect(harness.askerMessages()).toEqual([])
  })

  it("keeps the other bot's question open when the taker answers first", async () => {
    const { questionId, childId } = await askCharlieAndEndHome()

    botAnswerPayload(harness.db, harness.db.inbox.getMessageById(questionId)!)

    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)).toBe('answered')
    expect(harness.db.botRequestOutcomes.getBotRequestOutcome(childId)).toBeNull()
  })
})

/** Home's turn ends on a usage limit; its item has another id than the turn, as saved chats do. */
function limitedHome(plan: () => Plan, settingOn: () => boolean) {
  const turn = { kind: 'turn' as const, turnId: 'turn-1', state: 'completed', outcome: 'failure' }
  const words = agentSessionFailureWords(
    agentSessionFailureFact('usageLimitReached', { usageLimit: {} }),
    { surface: 'row' }
  )
  const read = async () => ({
    sessionId: HOME_SESSION,
    submissions: [],
    items: [
      { itemId: 'item-1', body: turn },
      {
        itemId: 'error',
        turnScope: { kind: 'turn', turnItemId: 'item-1' },
        body: { kind: 'status', ...words }
      }
    ]
  })
  const limited = limitedHost(HOME_SESSION, plan, settingOn)
  const host = {
    ...limited,
    usageLimitContinue: { ...limited.usageLimitContinue, noticeAt: async () => undefined },
    readUsageLimitContinue: async () => undefined,
    journalReads: async () => ({
      turnAttribution: async () => ({ messages: [] }),
      turnContinuation: async () => null,
      requestFailure: read
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed turn is settled from only these reads.
  setStructuredAgentSessionHost(host as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  return { sessionId: HOME_SESSION, kind: 'turn', id: 'item-1', outcome: 'failure', read } as never
}

it.each(['cancelled', 'failed', 'setting off', 'paused', 'cancelled while read', 'over at once'])(
  'tells the asker nothing while the bot is stopped at its limit, then once why it ended: %s',
  async (story) => {
    const harness = new Harness()
    try {
      const questionId = harness.askQuestion()
      const outcome = () => harness.db.botRequestOutcomes.getBotRequestOutcome(questionId)
      const told = () => harness.askerMessages().map(({ body }) => body)
      harness.setRunning(HOME_SESSION, true)
      harness.db.inbox.markAsRead([questionId], sessionMailTaker(HOME_SESSION))
      // An account move in progress, or a limit without a reset time, reads as no plan.
      let plan: Plan = story === 'setting off' ? undefined : { state: 'scheduled' }
      let settingOn = true
      const end = () => {
        if (plan && story !== 'paused') {
          plan = { state: story === 'failed' ? 'failed' : 'cancelled' }
        }
        settingOn = story !== 'setting off'
        harness.paused = story === 'paused'
        harness.reconciler.decideAll()
      }
      if (story === 'over at once') {
        plan = { state: 'cancelled' }
      }
      const failure = limitedHome(
        () => {
          const now = plan
          if (story === 'cancelled while read' && now?.state === 'scheduled') {
            end()
          }
          return now
        },
        () => settingOn
      )
      const report = settleBotRequestFailure(harness.runtime(), failure)
      trackBotTurnFailure(HOME_SESSION, report)
      harness.failed.add(HOME_SESSION)
      harness.setRunning(HOME_SESSION, false)
      await report
      await harness.quiesce()

      if (!/read|once/.test(story)) {
        expect([outcome(), told()]).toEqual([null, []])
        // Later mail queues behind the limit, and would wait for a person once the plan ends.
        harness.askQuestion('Queued meanwhile')
        harness.restart()
        await harness.quiesce()
        expect([outcome(), told()]).toEqual([null, []])
        end()
        await harness.quiesce()
      }
      expect(outcome()).toBe('unanswered')
      expect(told()).toEqual([expect.stringMatching(/hit its usage limit.*do it yourself/)])
    } finally {
      setStructuredAgentSessionHost(null)
      harness.dispose()
    }
  }
)
