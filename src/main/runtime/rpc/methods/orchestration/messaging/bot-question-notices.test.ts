import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import '../../../../orchestration/db/contract-constants'
import '../../../../orchestration/db/messages/mailbox-routing-page'
import { sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import type { QuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  chatTurnRunning,
  type ChatStateReader
} from '../../../../../native-chat/agent-session-wire/observations/chat-turn-running'
import type { StructuredAgentSessionStatusState } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { botQuestionNotices } from './bot-question-notices'

const BRAVO_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000301')
const BRAVO_MAILBOX = `orca_session_id:${BRAVO_SESSION}`

const running = (pendingPromptIds: string[] = []): StructuredAgentSessionStatusState => ({
  summary: { status: pendingPromptIds.length > 0 ? 'attention' : 'working', latestPrompt: 'q' },
  latestRequest: {
    kind: 'turn',
    id: 'turn-1',
    turnState: 'running',
    outcome: null,
    settledAt: undefined
  },
  owesWork: true,
  pendingPromptIds
})

const ENDED: StructuredAgentSessionStatusState = {
  summary: { status: 'idle', latestPrompt: 'q' },
  latestRequest: {
    kind: 'turn',
    id: 'turn-1',
    turnState: 'completed',
    outcome: 'success',
    settledAt: 1
  },
  owesWork: false,
  pendingPromptIds: []
}

class Harness {
  dir = mkdtempSync(path.join(tmpdir(), 'bot-question-notices-'))
  db = new OrchestrationDb(path.join(this.dir, 'orchestration.db'))
  chat: StructuredAgentSessionStatusState | null = null
  /** Runs once a chat read has taken its state. */
  afterRead?: () => void
  askerRunId = this.db.createRun({
    objective: 'ask',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-000000000302')
  }).id
  reconciler: QuestionReconciler
  stop: () => void

  constructor() {
    const readChat: ChatStateReader = async () => {
      const state = this.chat
      this.afterRead?.()
      return state
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botQuestionNotices and tellSender read only these runtime members on local run routing.
    const runtime = {
      getOrchestrationDb: () => this.db,
      bots: { list: () => [] },
      getLiveTerminalPaneKey: () => null,
      ensureStructuredAgentSessionHost: async () => {},
      notifyMessageArrived: () => {}
    } as never
    const started = startRestingQuestionReconciler(
      this.db,
      (taker, messageIds) => botQuestionNotices(runtime, taker, messageIds, readChat),
      {
        chatRunning: async (sessionId) => {
          const state = await readChat(sessionId)
          return state ? chatTurnRunning(state) : null
        },
        chatReceiving: (mailbox) => (mailbox === BRAVO_MAILBOX ? BRAVO_SESSION : null)
      }
    )
    this.reconciler = started.reconciler
    this.stop = started.stop
  }

  get askerMailbox(): string {
    return `run:${this.askerRunId}`
  }

  async observe(chat: StructuredAgentSessionStatusState): Promise<void> {
    this.chat = chat
    this.reconciler.chatObserved(BRAVO_SESSION, chatTurnRunning(chat))
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await this.reconciler.settled()
    }
  }

  /** Alpha asks Bravo, and Bravo's running turn takes the question. */
  async askAndTake(group?: BotRequestRecord['group']): Promise<string> {
    const record: BotRequestRecord = {
      fromBotId: 'agent_alpha',
      fromBotName: 'Alpha',
      toBotId: 'agent_bravo',
      toBotName: 'Bravo',
      purpose: 'question',
      depth: 1,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null,
      group
    }
    const admitted = this.db.admitBotRequest({
      rootKey: 'root:review',
      fromBotId: 'agent_alpha',
      toBotId: 'agent_bravo',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify(record),
      message: {
        from: this.askerMailbox,
        to: BRAVO_MAILBOX,
        subject: 'Review draft',
        body: 'Please review this.',
        type: 'question',
        runId: this.askerRunId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`question not admitted: ${admitted.kind}`)
    }
    await this.observe(running())
    this.db.markAsRead([admitted.message.id], sessionMailTaker(BRAVO_SESSION))
    await this.observe(running())
    return admitted.message.id
  }

  askerBodies(): string[] {
    return this.db.getAllMessages(this.askerMailbox).map((message) => message.body)
  }

  dispose(): void {
    this.stop()
    this.db.close()
    rmSync(this.dir, { recursive: true, force: true })
  }
}

describe('bot question notices', () => {
  let harness: Harness

  beforeEach(() => {
    harness = new Harness()
  })

  afterEach(() => harness.dispose())

  it('tells the sender once that the chat waits on its owner, and how it ends later', async () => {
    const questionId = await harness.askAndTake()
    expect(harness.askerBodies()).toEqual([])

    await harness.observe(running(['approval-1']))
    expect(harness.askerBodies()).toEqual([
      `Bravo's chat is waiting for its owner to approve or answer something, so Bravo hasn't finished your question ${questionId} ("Review draft") yet. Bravo continues once they respond there, and Orca tells you if it ends without answering, so don't redo it. If it can't wait, decide without it and tell Bravo so it doesn't also do it.`
    ])
    // Still open: no outcome, and the sender's question is not settled by this notice.
    expect(harness.db.getBotRequestOutcome(questionId)).toBeNull()
    expect(harness.db.getAllMessages(harness.askerMailbox)[0]?.thread_id).toBeNull()

    // Later observations, a second prompt, and a restart's decideAll add no notice.
    await harness.observe(running(['approval-1', 'approval-2']))
    harness.reconciler.decideAll()
    await harness.observe(running(['approval-2']))
    expect(harness.askerBodies()).toHaveLength(1)

    // The owner denied it and the turn ended without answering: the sender hears the end.
    await harness.observe(ENDED)
    expect(harness.askerBodies()).toHaveLength(2)
    expect(harness.askerBodies()).toContain(
      "Bravo ended its turn without answering your question, so do it yourself or tell your owner that Bravo couldn't take it."
    )
    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')
  })

  it('words nothing held when the turn ends while the wording reads the chat', async () => {
    await harness.askAndTake()
    harness.afterRead = () => {
      harness.afterRead = undefined
      harness.chat = ENDED
      harness.reconciler.chatObserved(BRAVO_SESSION, false)
    }
    await harness.observe(running(['approval-1']))
    expect(harness.askerBodies()).toEqual([
      "Bravo ended its turn without answering your question, so do it yourself or tell your owner that Bravo couldn't take it."
    ])
  })

  it("settles a room's question at once when its chat waits on its owner", async () => {
    const questionId = await harness.askAndTake({
      id: 'group-1',
      rootRequestId: 'root-1',
      rootSequence: 1,
      sourceSessionId: 'source',
      targetSessionId: BRAVO_SESSION
    })
    await harness.observe(running(['approval-1']))
    expect(harness.askerBodies()).toEqual([
      "Bravo ended its turn without answering your question, so do it yourself or tell your owner that Bravo couldn't take it."
    ])
    expect(harness.db.getBotRequestOutcome(questionId)).toBe('unanswered')

    await harness.observe(ENDED)
    expect(harness.askerBodies()).toHaveLength(1)
  })

  it('holds a goal paused on its open question like a prompt', async () => {
    const questionId = await harness.askAndTake()
    await harness.observe({
      ...ENDED,
      summary: {
        status: 'idle',
        latestPrompt: 'q',
        openAsyncQuestion: { itemId: 'ask-1', text: 'Which branch?' }
      },
      goalContinues: true
    })
    expect(harness.askerBodies()).toEqual([expect.stringContaining('waiting for its owner')])
    expect(harness.db.getBotRequestOutcome(questionId)).toBeNull()
  })

  it('a late answer retires only its own notice in the asking mailbox', async () => {
    const first = await harness.askAndTake()
    const second = await harness.askAndTake()
    await harness.observe(ENDED)
    const notice = (id: string) =>
      harness.db.getAllMessages(harness.askerMailbox).find((row) => row.reply_to === id)
    const mailbox = { to: harness.askerMailbox, runId: harness.askerRunId }
    expect(notice(first)?.read).toBe(0)
    expect(harness.db.recordBotAnswer(first, mailbox)?.supersededNotice).toBeUndefined()
    expect(notice(first)?.read).toBe(1)
    expect(notice(second)?.read).toBe(0)
    harness.db.markAsRead([notice(second)!.id], { kind: 'orca' })
    expect(harness.db.recordBotAnswer(second, mailbox)?.supersededNotice).toBe(true)
  })
})
