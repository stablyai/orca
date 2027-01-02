import { expect, it, onTestFinished } from 'vitest'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '#shared/bot-types'
import type { StructuredSendAnswer } from '../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getQuestionTaker } from '../../runtime/orchestration/db/messages/mail-taker'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getRemoteOwnedQuestion } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { currentRunCoordinatorOrcaSessionId } from '../../runtime/orchestration/db/runs/run-coordinator-orca-session'
import { QuestionReconciler } from '../../runtime/orchestration/mailbox/questions/question-reconciler'
import { startRestingQuestionReconciler } from '../../runtime/orchestration/mailbox/questions/question-reconciler.test-fixture'
import { QuestionTakerHolds } from '../../runtime/orchestration/mailbox/questions/question-taker-holds'
import { StructuredSessionMail } from '../../runtime/orchestration/mailbox/routing/structured-session-mail'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { workerAskNotices } from '../../runtime/rpc/methods/orchestration/messaging/worker-ask-notices'
import { makeTestBot } from '../core/bot.test-fixture'
import { botHomeLifecycle } from '../workspaces/bot-home-lifecycle'
import { handOverReplacedBotChatRuns } from './bot-chat-replacement'
import type { BotChatHost } from './bot-chat-session'

const OLD_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c8401')
const CLEARED_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c8403')
const ADOPTED_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c8402')

function setup() {
  const db = new OrchestrationDb(':memory:')
  const running = new Set<string>([OLD_HOME])
  const woken: [string, string][] = []
  const remoteNoticeIds: string[] = []
  let bot: Bot = makeTestBot({
    id: 'bot-84166',
    name: 'Helper',
    chatSessionId: OLD_HOME,
    folderWorkspaceId: 'home'
  })
  const sessions = new Set<string>([OLD_HOME])
  let structuredSessionMail: StructuredSessionMail | undefined
  let onNotify: ((to: string, type: string) => void) | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replacement and worker-ask notices read only these members.
  const runtime = {
    parts: {
      commands: { automations: { list: () => [] } },
      bots: { botItems: { existingStore: async () => null }, records: { list: () => [bot] } },
      orchestration: {
        getExistingOrchestrationDb: () => db,
        getOrchestrationDb: () => db,
        ensureOrchestrationFederationRelay: () => {},
        getTerminalOrchestrationCliTarget: () => null
      },
      mail: {
        get structuredSessionMail() {
          return structuredSessionMail
        },
        notifyMessageArrived: (to: string, type: string) => {
          woken.push([to, type])
          onNotify?.(to, type)
        },
        hasMessageWaiterFor: () => false,
        readTerminalMailHold: () => null,
        waitForMailHoldVerdict: async () => null
      }
    },
    notifyMessageWaiters: () => {}
  } as unknown as OrcaRuntimeService
  const holds = new QuestionTakerHolds()
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => {
      const local = workerAskNotices(runtime, taker)
      return (notice) => {
        if (notice.kind === 'remote-ask') {
          remoteNoticeIds.push(notice.messageId)
          db.db
            .prepare(
              `UPDATE remote_owned_questions SET ended = 'unanswered', awaiting = NULL
               WHERE message_id = ? AND awaiting = 1 AND ended IS NULL`
            )
            .run(notice.messageId)
          return 'told'
        }
        return local(notice)
      }
    },
    { chatRunning: async (sessionId) => running.has(sessionId) },
    holds
  )
  onTestFinished(() => {
    stop()
    db.close()
  })

  const run = db.runs.createRun({
    objective: 'Ship',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD_HOME
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'Work' })
  const dispatch = createRootDispatch(db, task.id, 'term_worker')
  const { message: localAsk } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Deploy now?'
  })
  const link = openRemoteRunLink(db, run.id, {
    environmentId: 'env_box',
    name: 'Box',
    peerFingerprint: 'fp-host',
    homePeerFingerprint: 'fp-home',
    pairingRevision: 1
  })
  const remoteAsk = db.messages.insertMessage({
    from: 'term_remote',
    to: `run:${run.id}`,
    subject: 'Question',
    body: 'Remote deploy?',
    type: 'question',
    runId: run.id
  })
  db.db
    .prepare(
      `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
       VALUES (?, ?, ?, 'env_box', 'ctx_remote')`
    )
    .run(remoteAsk.id, link.conversation_id, run.id)
  const closedRemoteAsk = db.messages.insertMessage({
    from: 'term_remote_done',
    to: `run:${run.id}`,
    subject: 'Question',
    body: 'Settled remote?',
    type: 'question',
    runId: run.id
  })
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, task_id, environment_id, status, worker_state)
       VALUES ('ctx_remote_done', ?, ?, ?, 'env_box', 'completed', 'succeeded')`
    )
    .run(link.conversation_id, run.id, task.id)
  db.db
    .prepare(
      `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
       VALUES (?, ?, ?, 'env_box', 'ctx_remote_done')`
    )
    .run(closedRemoteAsk.id, link.conversation_id, run.id)
  const { message: withdrawnAsk } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Withdrawn?'
  })
  const { message: answeredAsk } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Already answered?'
  })
  db.questions.answerQuestion({
    messageId: answeredAsk.id,
    runId: run.id,
    body: 'Done',
    consumerGeneration: db.runs.getRun(run.id)!.consumer_generation
  })
  db.inbox.markAsReadAndDelivered([localAsk.id, remoteAsk.id, closedRemoteAsk.id], {
    kind: 'session',
    sessionId: OLD_HOME
  })
  db.inbox.markAsRead([withdrawnAsk.id], { kind: 'dropped', why: 'withdrawn' })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botHomeLifecycle reads only these host store members.
  const host = {
    conversation: async () => ({ journal: { queuedMessages: { list: async () => [] } } }),
    serialize: async (_id: string, fn: () => Promise<void>) => fn(),
    mutations: { setUserConversationName: async () => null },
    tabs: {
      isSessionTabVisible: () => true,
      setSessionTabVisibility: async () => {}
    },
    deps: {
      agents: {},
      store: {
        getConversation: (id: string) =>
          sessions.has(id)
            ? { sessionId: id, provider: bot.agent, location: { workspaceId: 'folder:home' } }
            : null,
        listConversations: () => [],
        lineageRevision: () => 0,
        latestClearedFrom: (id: string) => (id === CLEARED_HOME ? OLD_HOME : null)
      }
    }
  } as unknown as BotChatHost

  let onCreate: ((sessionId: string) => Promise<void>) | null = null
  const lifecycle = botHomeLifecycle({
    bots: {
      list: () => [bot],
      setHome: async (_id, _of, home) => {
        bot = { ...bot, chatSessionId: home.sessionId }
        return bot
      }
    },
    createChat: async (_bot, sessionId) => {
      if (onCreate) {
        await onCreate(sessionId)
      }
      sessions.add(sessionId)
    },
    showTab: async () => {},
    closeChat: async (sessionId) => {
      running.delete(sessionId)
      reconciler.chatObserved(sessionId, false)
      await Promise.resolve()
      return { stopped: true, reason: 'evict' }
    },
    holdQuestions: (sessionId) => holds.hold(`session:${sessionId}`),
    handOverRuns: (saved, of, replaced, next) =>
      handOverReplacedBotChatRuns(runtime, saved, replaced, next, of),
    dropUnreadMail: async () => {},
    moveRunChat: async () => {}
  })

  return {
    db,
    bot: () => bot,
    runtime,
    sessions,
    run,
    dispatch,
    localAsk,
    remoteAsk,
    closedRemoteAsk,
    withdrawnAsk,
    answeredAsk,
    woken,
    running,
    reconciler,
    host,
    lifecycle,
    remoteNoticeIds,
    setOnCreate: (fn: ((sessionId: string) => Promise<void>) | null) => {
      onCreate = fn
    },
    useDelivery: (mail: StructuredSessionMail, notify: (to: string, type: string) => void) => {
      structuredSessionMail = mail
      onNotify = notify
    }
  }
}

it('holds reconciler during replace, reopens local+remote asks as unread without handover copy changes, and tells once if the new Home reads and stops', async () => {
  const s = setup()
  await Promise.resolve()
  await s.reconciler.settled()

  const nextHome = await s.lifecycle.replace(s.host, s.bot(), 'owner')
  await Promise.resolve()
  await s.reconciler.settled()

  // Replaced close did not tell the workers; both local and remote asks returned to unread.
  expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBeNull()
  expect(getRemoteOwnedQuestion(s.db, s.remoteAsk.id)).toMatchObject({
    taken_by: null,
    awaiting: null,
    ended: null
  })
  expect(s.db.inbox.getMessageById(s.localAsk.id)).toMatchObject({
    read: 0,
    delivered_at: null,
    whole_offer_operation_id: null
  })
  expect(s.db.inbox.getMessageById(s.remoteAsk.id)).toMatchObject({
    read: 0,
    delivered_at: null,
    whole_offer_operation_id: null
  })
  // Answered, settled-remote, and person-withdrawn asks stay untouched.
  expect(s.db.inbox.getMessageById(s.answeredAsk.id)?.read).toBe(1)
  expect(s.db.inbox.getMessageById(s.closedRemoteAsk.id)?.read).toBe(1)
  expect(s.db.inbox.getMessageById(s.withdrawnAsk.id)?.read).toBe(1)
  expect(s.woken).toContainEqual([`run:${s.run.id}`, 'question'])
  // Handover notice keeps exact existing sentences (no added worker-ask sentence).
  const notices = s.db.inbox.getAllMessagesForHandle(`${ORCA_SESSION_ADDRESS_PREFIX}${nextHome}`)
  expect(notices).toHaveLength(1)
  expect(notices[0]!.body).toBe(
    `Your previous Home Chat (chat:${OLD_HOME}) was replaced. Its active orchestration Runs, chat-bound waits and open incoming requests were handed over here.\nActive workers: dispatch:${s.dispatch.id} ("Work").`
  )

  // Idle new Home triggers no unanswered notice.
  s.reconciler.chatObserved(nextHome, false)
  s.reconciler.decideAll()
  await s.reconciler.settled()
  expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBeNull()
  expect(s.remoteNoticeIds.filter((id) => id === s.remoteAsk.id)).toEqual([])

  // Once the new Home reads them and stops without answering, each worker is told once.
  s.running.add(nextHome)
  s.db.inbox.markAsRead([s.localAsk.id, s.remoteAsk.id], {
    kind: 'session',
    sessionId: nextHome
  })
  await Promise.resolve()
  await s.reconciler.settled()
  expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBeNull()

  s.running.delete(nextHome)
  s.reconciler.chatObserved(nextHome, false)
  await s.reconciler.settled()
  expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBe('unanswered')
  expect(getRemoteOwnedQuestion(s.db, s.remoteAsk.id)).toMatchObject({
    ended: 'unanswered',
    awaiting: null
  })
  expect(s.remoteNoticeIds.filter((id) => id === s.remoteAsk.id)).toEqual([s.remoteAsk.id])
  const workerNotices = s.db.inbox
    .getAllMessagesForHandle(`dispatch:${s.dispatch.id}`)
    .filter((m) => m.thread_id === s.localAsk.id)
  expect(workerNotices).toHaveLength(1)
})

it('settles held Run cards (including /clear-continued Home) via real StructuredSessionMail without duplicate-delivering accepted new-Home asks or touching adopted pre-existing Runs', async () => {
  const s = setup()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lineage lookup reads only deps.store.latestClearedFrom.
  setStructuredAgentSessionHost(s.host as unknown as StructuredAgentSessionHost)
  onTestFinished(() => setStructuredAgentSessionHost(null))
  const cards = new Map<string, StructuredSendAnswer>()
  const bodies = new Map<string, AgentJournalMessageItem>()
  const sends: { sessionId: string; operationId: string; mailbox: string }[] = []
  let activeHome: string = OLD_HOME
  let targetForOld: string = OLD_HOME
  const observe = async (_sessionId: string, operationId: string) =>
    cards.get(operationId) ?? ({ kind: 'absent' } as const)
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => s.db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (mailbox) => {
      if (!mailbox.startsWith('run:')) {
        return null
      }
      const run = s.db.runs.getRun(mailbox.slice('run:'.length))
      const sessionId = run ? currentRunCoordinatorOrcaSessionId(run) : null
      if (sessionId === OLD_HOME && activeHome === OLD_HOME) {
        return { sessionId: targetForOld, dispatchId: null }
      }
      return sessionId === activeHome ? { sessionId, dispatchId: null } : null
    },
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    host: {
      send: async ({ sessionId, operationId, body }) => {
        sends.push({ sessionId, operationId, mailbox: `run:${s.run.id}` })
        bodies.set(operationId, body)
        if (sessionId === OLD_HOME || sessionId === CLEARED_HOME) {
          cards.set(operationId, { kind: 'waiting' })
          return { kind: 'queued' }
        }
        cards.set(operationId, { kind: 'accepted' })
        return { kind: 'sent', state: 'accepted' }
      },
      observe,
      observeMail: async (attempt) => ({
        epoch: '',
        state: await observe(attempt.session_id, attempt.operation_id),
        body: bodies.get(attempt.operation_id) ?? null,
        withdrawal: cards.get(attempt.operation_id)?.kind === 'withdrawn' ? 'system' : 'unknown'
      }),
      withdraw: async (_sessionId, operationId) => {
        const withdrawn = { kind: 'withdrawn' } as const
        cards.set(operationId, withdrawn)
        return withdrawn
      },
      wakeQueue: () => {},
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })
  s.useDelivery(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling moved mail reads only the delivery.
    new StructuredSessionMail({ getPointerDelivery: () => delivery } as never),
    (to) => void delivery.deliverForHandle(to)
  )

  // Waiting card on OLD_HOME (delivered whole to ADOPTED_HOME during settleMoved) + accepted-but-unsettled card on OLD_HOME.
  const waitingAsk = s.db.questions.createQuestion({
    runId: s.run.id,
    dispatchId: s.dispatch.id,
    askerHandle: 'term_worker',
    question: 'Waiting card?'
  }).message
  await delivery.deliverRestoredForHandle(`run:${s.run.id}`)
  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME])

  const acceptedRun = s.db.runs.createRun({
    objective: 'Accepted',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD_HOME
  })
  const acceptedTask = s.db.tasks.createTask({ runId: acceptedRun.id, spec: 'Work2' })
  const acceptedDispatch = createRootDispatch(s.db, acceptedTask.id, 'term_worker2')
  const acceptedOldAsk = s.db.questions.createQuestion({
    runId: acceptedRun.id,
    dispatchId: acceptedDispatch.id,
    askerHandle: 'term_worker2',
    question: 'Accepted unsettled on /clear successor?'
  }).message
  // Delivery resolves /clear-continued Home to CLEARED_HOME while bot.chatSessionId stays OLD_HOME.
  targetForOld = CLEARED_HOME
  await delivery.deliverRestoredForHandle(`run:${acceptedRun.id}`)
  expect(sends[1]!.sessionId).toBe(CLEARED_HOME)
  cards.set(sends[1]!.operationId, { kind: 'accepted' })

  // Pre-existing Run already owned by ADOPTED_HOME must remain untouched by adopt().
  const ownRun = s.db.runs.createRun({
    objective: 'Own',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: ADOPTED_HOME
  })
  const ownTask = s.db.tasks.createTask({ runId: ownRun.id, spec: 'OwnWork' })
  const ownDispatch = createRootDispatch(s.db, ownTask.id, 'term_own')
  const ownReadAsk = s.db.questions.createQuestion({
    runId: ownRun.id,
    dispatchId: ownDispatch.id,
    askerHandle: 'term_own',
    question: 'Adopted own ask?'
  }).message
  s.db.inbox.markAsReadAndDelivered([ownReadAsk.id], { kind: 'session', sessionId: ADOPTED_HOME })

  s.sessions.add(ADOPTED_HOME)
  s.running.add(ADOPTED_HOME)
  activeHome = ADOPTED_HOME
  await s.lifecycle.adopt(s.host, s.bot(), 'owner', OLD_HOME, ADOPTED_HOME)
  await delivery.deliverRestoredForHandle(`run:${s.run.id}`)
  await delivery.deliverRestoredForHandle(`run:${acceptedRun.id}`)
  await Promise.resolve()
  await s.reconciler.settled()

  // Waiting card was withdrawn from OLD_HOME and delivered once to ADOPTED_HOME (never wiped back to unread).
  expect(cards.get(sends[0]!.operationId)).toEqual({ kind: 'withdrawn' })
  expect(s.db.inbox.getMessageById(waitingAsk.id)?.read).toBe(1)
  expect(getQuestionTaker(s.db, waitingAsk.id)).toBe(`session:${ADOPTED_HOME}`)
  expect(sends.filter(({ sessionId }) => sessionId === ADOPTED_HOME)).toHaveLength(2)
  // Accepted-but-unsettled OLD_HOME card was reopened and delivered once to ADOPTED_HOME with no false OLD_HOME notice.
  expect(s.db.questions.getQuestion(acceptedOldAsk.id)?.told).toBeNull()
  expect(getQuestionTaker(s.db, acceptedOldAsk.id)).toBe(`session:${ADOPTED_HOME}`)
  // ADOPTED_HOME's pre-existing Run ask stayed untouched.
  expect(s.db.inbox.getMessageById(ownReadAsk.id)?.read).toBe(1)
  expect(getQuestionTaker(s.db, ownReadAsk.id)).toBe(`session:${ADOPTED_HOME}`)
})

it('applies a shared hold taken before lazy reconciler start until released', async () => {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const run = db.runs.createRun({
    objective: 'Restart',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD_HOME
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'Work' })
  const dispatch = createRootDispatch(db, task.id, 'term_worker')
  const { message: ask } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Before DB open?'
  })
  db.inbox.markAsReadAndDelivered([ask.id], { kind: 'session', sessionId: OLD_HOME })

  const holds = new QuestionTakerHolds()
  const release = holds.hold(`session:${OLD_HOME}`)
  const told: string[] = []
  const reconciler = new QuestionReconciler(db, {
    readable: () => true,
    holds,
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false,
      shellOpen: () => false,
      botDeleted: () => false
    },
    notices: async () => (notice) => {
      told.push(notice.messageId)
      return 'told'
    },
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const stop = reconciler.start()
  onTestFinished(stop)
  await reconciler.settled()
  expect(told).toEqual([])

  release()
  await reconciler.settled()
  expect(told).toEqual([ask.id])
})

it('holds during closeChat and releases to notify when replacement fails before handover', async () => {
  const s = setup()
  await Promise.resolve()
  await s.reconciler.settled()
  let checkedMidFlight = false
  s.setOnCreate(async () => {
    await s.reconciler.settled()
    expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBeNull()
    expect(s.remoteNoticeIds).toEqual([])
    checkedMidFlight = true
    throw new Error('agent_unavailable')
  })

  await expect(s.lifecycle.replace(s.host, s.bot(), 'owner')).rejects.toThrow('agent_unavailable')
  expect(checkedMidFlight).toBe(true)
  await Promise.resolve()
  await s.reconciler.settled()

  expect(s.db.questions.getQuestion(s.localAsk.id)?.told).toBe('unanswered')
  expect(getRemoteOwnedQuestion(s.db, s.remoteAsk.id)).toMatchObject({
    ended: 'unanswered',
    awaiting: null
  })
  expect(s.remoteNoticeIds.filter((id) => id === s.remoteAsk.id)).toEqual([s.remoteAsk.id])
})
