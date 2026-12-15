import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { MailPointerRepointScheduler } from '../../mailbox/notifications/mail-pointer-repoint-scheduler'
import { settleDeletedChat, type ChatEndDeps } from './chat-end'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { deleteOrcaChat } from '../../../../native-chat/chat-deletion/orca-chat-delete'
import { forgetHostNativeChats } from '../../../../workspaces/cleanup/chat-history/deleted-workspace-native-chats'
import { waitForQuestionAnswer } from '../../mailbox/questions/question-answer-delivery'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { reconsiderWorkerRest } from '../turn-stops/worker-presence-report'
import type { OrcaRuntimeService } from '../../../orca-runtime'

const id = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const leaf = testOrcaSessionId('6b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a22')
const address = `orca_session_id:${id}`
const cleanup: (() => void)[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  cleanup.splice(0).forEach((f) => f())
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'deleted-chat-'))
  const file = join(dir, 'orchestration.db')
  let db = new OrchestrationDb(file)
  const record = agentSessionRecordFixture({ sessionId: id })
  const records = new Map([[String(id), record]])
  const deleted = new Set<string>()
  const state = { refuse: false, visible: false, open: false }
  const wakes: string[] = []
  const live = new Map<string, string>()
  const waits = new Map<string, () => void>()
  const scheduler = new MailPointerRepointScheduler(() => {})
  const retries = new Map<string, () => Promise<boolean>>()
  scheduler.retryGoneReport = (key, fn) => {
    retries.set(key, fn)
  }
  const get = (key: string) => records.get(key) ?? null
  const list = () => [...records.values()]
  const forget = (ids: string[]) => {
    if (state.refuse) {
      return false
    }
    for (const key of ids) {
      records.delete(key)
      deleted.add(key)
    }
    return true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deletion owners' host and record operations are used.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        listRecords: list,
        listConversations: list,
        getRecord: get,
        getConversation: get,
        latestClearedFrom: (key: string) => (key === leaf ? id : null),
        isSessionInBackground: () => true,
        deletedChats: { hasSession: (key: string) => deleted.has(key) },
        forgetChat: async ({ sessionIds }: { sessionIds: string[] }) => forget(sessionIds),
        forgetIdleChat: async ({ sessionId }: { sessionId: string }) => forget([sessionId])
      },
      hasOpenDispatch: () => state.open,
      onSessionTabHidden: (key: string, _tab?: string, forgotten?: boolean) => {
        if (forgotten) {
          void runtime.settleDeletedChat(key, [key])
        }
      }
    },
    hasSession: () => false,
    isSessionTabVisible: () => state.visible,
    setSessionTabVisibility: async (key: string) => {
      expect(get(key)).toBeNull()
    },
    mutations: { removeStatus: () => {} },
    serialize: (_key: string, fn: () => unknown) => fn()
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real SQLite and lifecycle owners, with in-memory terminal and waiter observations.
  const runtime = {
    getExistingOrchestrationDb: () => db,
    getOrchestrationDb: () => db,
    getRuntimeId: () => 'epoch',
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    readMachineName: () => 'test',
    forgetStructuredSessionMail: () => {},
    getLiveTerminalPaneKey: () => null,
    getTerminalProcessIncarnation: () => null,
    hasMessageWaiterFor: (h: string) => waits.has(h),
    waitForMessage: (h: string) => new Promise<void>((resolve) => waits.set(h, resolve)),
    notifyMessageWaiters: (h: string) => {
      waits.get(h)?.()
      return waits.delete(h)
    },
    settleDeletedChat: (root: string, ids: string[]) => settleDeletedChat(deps, root, ids)
  } as unknown as OrcaRuntimeService
  const deps: ChatEndDeps = {
    runtime,
    scheduler,
    reports: {
      getDb: () => db,
      isWaitingForMail: (h) => waits.has(h),
      notify: (h) => wakes.push(h),
      retryGoneReport: (key, fn) => scheduler.retryGoneReport(key, fn)
    },
    terminals: {
      reachesOpenTerminal: (h) => live.has(h),
      resolveTerminal: (h) =>
        live.has(h)
          ? {
              ptyId: live.get(h)!,
              handle: h,
              paneKeys: [],
              lastAgentStatus: null,
              lastAgentStatusObservedLive: false
            }
          : null
    }
  }
  const run = db.createRun({
    objective: 'test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: id
  })
  const mailbox = `run:${run.id}`
  const dispatch = (handle: string, runId = run.id) => {
    const task = db.createTask({ runId, spec: 'work' })
    return db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: handle,
      creator: { kind: 'system' },
      maxDepth: 5
    })
  }
  const mail = (from: string, to = mailbox) =>
    db.insertMessage({ runId: run.id, from, to, subject: 'Review' })
  cleanup.push(() => {
    scheduler.clear()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    runtime,
    state,
    record,
    records,
    deleted,
    wakes,
    live,
    waits,
    run,
    mailbox,
    dispatch,
    mail,
    retries,
    deps,
    get db() {
      return db
    },
    restart() {
      db.close()
      db = new OrchestrationDb(file)
      return db
    },
    bulk: () => forgetHostNativeChats([record], async () => true),
    delete: () => deleteOrcaChat(runtime, id)
  }
}

it.each(['delete', 'bulk', 'gone before hide'])(
  'abandons a direct assignment with one durable report on %s',
  async (mode) => {
    const s = setup()
    const parent = s.db.createRun({
      objective: 'parent',
      coordinatorHandle: 'term_parent',
      coordinatorPaneKey: null
    })
    const to = `run:${parent.id}`
    s.live.set(to, 'parent')
    const d = s.dispatch(address, parent.id)
    expect(d.process_incarnation).toBeNull()
    const pending = s.mail(to, `dispatch:${d.id}`)
    s.mail(to)
    s.state.visible = mode === 'gone before hide'
    if (mode === 'gone before hide') {
      expect(d.assignee_orca_session_id).toBe(id)
      s.db.db
        .prepare("UPDATE dispatch_contexts SET assignee_handle='term_old' WHERE id=?")
        .run(d.id)
    }
    if (mode === 'delete') {
      expect(await s.delete()).toEqual({ outcome: 'deleted' })
    } else {
      expect(await s.bulk()).toMatchObject({ deleted: 1 })
    }
    expect(s.deleted.has(id)).toBe(true)
    expect(s.db.getDispatchContextById(d.id)).toMatchObject({
      status: 'failed',
      last_failure: 'abandoned',
      capability_revoked_at: expect.any(String)
    })
    expect(s.db.getTask(d.task_id)?.status).toBe('blocked')
    expect(s.db.getMessageById(pending.id)?.read).toBe(1)
    await s.runtime.settleDeletedChat(id, [id])
    expect(s.db.getUnreadMessages(to)).toMatchObject([
      { body: expect.stringContaining('chat was deleted with 2 of your messages pending') }
    ])
    expect(s.wakes).toEqual([to])
    expect(readWorkerPresence(s.db, d.id)?.report).toBeNull()
  }
)

it('preserves refused and still-owned mail through both guards', async () => {
  const s = setup()
  const m = s.mail('term_a')
  s.state.open = true
  expect(await s.delete()).toMatchObject({ reason: 'workers' })
  expect(await s.bulk()).toMatchObject({ deleted: 0 })
  s.state.open = false
  s.state.refuse = true
  expect(await s.bulk()).toMatchObject({ deleted: 0 })
  expect(await s.delete()).toMatchObject({ outcome: 'refused' })
  expect(s.db.getMessageById(m.id)?.read).toBe(0)
  expect(s.db.getRun(s.run.id)?.consumer_generation).toBe(1)
})

it('groups a lineage across roles, with one take for sibling waits and a late takeover answer', async () => {
  const s = setup()
  s.records.set(leaf, agentSessionRecordFixture({ sessionId: leaf }))
  const d = s.dispatch('term_a')
  const from = `dispatch:${d.id}`
  const other = s.dispatch('term_b')
  const second = `dispatch:${other.id}`
  s.live.set(second, 'b')
  const questions = [1, 2].map(
    () =>
      s.db.createQuestion({
        runId: s.run.id,
        dispatchId: d.id,
        askerHandle: 'term_a',
        question: 'Review?'
      }).message.id
  )
  const wait = (questionId: string) =>
    waitForQuestionAnswer({
      runtime: s.runtime,
      questionId,
      readQuestion: () => s.db.getQuestionRaw(questionId),
      closedMessage: 'closed',
      timeoutMs: 10000
    })
  const waits = questions.map(wait)
  const direct = s.mail(from, `orca_session_id:${leaf}`)
  s.db.reserveStructuredMailSend(
    {
      mailbox_handle: direct.to_handle,
      message_id: direct.id,
      session_id: leaf,
      operation_id: 'offered',
      minted_at_ms: 1
    },
    undefined,
    true
  )
  s.mail(second)
  s.mail(address)
  s.mail('term_dead')
  s.mail('orca:background-tasks')
  expect(await s.delete()).toEqual({ outcome: 'deleted' })
  expect(s.deleted.size).toBe(2)
  expect(await Promise.all(waits)).toMatchObject([{ told: 'dropped' }, { told: 'dropped' }])
  expect(s.db.getInbox().filter((m) => m.to_handle === from)).toMatchObject([
    { body: expect.stringContaining('3 of your messages'), read: 1 }
  ])
  expect(s.wakes).toEqual([second])
  expect(s.db.getStructuredMailSendMailboxes()).toEqual([])
  expect(s.db.getUnreadMessages(s.mailbox)).toHaveLength(2)
  const next = s.db.bindRun({
    runId: s.run.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: leaf
  })!
  const resumed = wait(questions[0]!)
  s.db.answerQuestion({
    messageId: questions[0]!,
    runId: s.run.id,
    consumerGeneration: next.consumer_generation,
    body: 'Yes'
  })
  s.runtime.notifyMessageWaiters(`question:${d.id}:${questions[0]}`)
  expect(await resumed).toMatchObject({ answer: 'Yes' })
})

it('rolls back a failed notice, then retries without touching a new generation', async () => {
  const s = setup()
  const from = `dispatch:${s.dispatch('term_a').id}`
  s.live.set(from, 'a')
  const m = s.mail(from)
  s.db.db.exec(
    "CREATE TEMP TRIGGER fail_notice BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'failed notice'); END"
  )
  await s.delete()
  expect(s.wakes).toEqual([])
  expect(s.db.getRun(s.run.id)?.consumer_generation).toBe(1)
  s.db.db.exec('DROP TRIGGER fail_notice')
  s.db.bindRun({
    runId: s.run.id,
    coordinatorPaneKey: null,
    coordinatorHandle: null,
    coordinatorOrcaSessionId: leaf
  })
  await s.retries.get(`chat:${id}`)!()
  expect(s.db.getMessageById(m.id)?.read).toBe(0)
  expect(s.db.getRun(s.run.id)?.coordinator_orca_session_id).toBe(leaf)
})

it('keeps a pending loss across a failed report insert and restart', async () => {
  const s = setup()
  const parent = s.db.createRun({
    objective: 'parent',
    coordinatorHandle: 'term_parent',
    coordinatorPaneKey: null
  })
  const d = s.dispatch(address, parent.id)
  s.db.db.exec(
    "CREATE TEMP TRIGGER fail_report BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'failed report'); END"
  )
  await s.delete()
  expect(readWorkerPresence(s.db, d.id)?.report).toContain('chat was deleted')
  expect(s.retries.has(d.id)).toBe(true)
  const db = s.restart()
  expect(reconsiderWorkerRest(db, d.id, s.deps.reports)).toBe(true)
  expect(reconsiderWorkerRest(db, d.id, s.deps.reports)).toBe(false)
  expect(db.getUnreadMessages(`run:${parent.id}`)).toHaveLength(1)
})

it('settles bot requests once and replies separately to paired questions sharing a thread', async () => {
  const s = setup()
  const from = `dispatch:${s.dispatch('term_a').id}`
  s.live.set(from, 'a')
  for (const purpose of ['question', 'handoff'] as const) {
    s.db.admitBotRequest({
      rootKey: purpose,
      fromBotId: null,
      toBotId: 'bot',
      purpose,
      depth: 0,
      record: '{}',
      message: {
        id: `msg_${purpose}`,
        from,
        to: s.mailbox,
        runId: s.run.id,
        type: purpose,
        subject: purpose
      }
    })
  }
  for (const type of ['question', 'question', 'status'] as const) {
    const i = s.db.getInbox().length
    s.db.insertPeerMailMessage({
      conversationId: 'conv_a',
      peerFingerprint: 'paired',
      remoteParty: null,
      message: {
        id: `msg_p${i}`,
        from: 'remote',
        to: s.mailbox,
        runId: s.run.id,
        subject: 'Review',
        type,
        threadId: 'same'
      }
    })
  }
  await s.delete()
  await s.runtime.settleDeletedChat(id, [id])
  expect(s.db.getBotRequestOutcome('msg_question')).toBe('dropped')
  expect(s.db.getBotRequestOutcome('msg_handoff')).toBe('dropped')
  expect(s.db.getUnreadMessages(from)).toMatchObject([
    { body: expect.stringContaining('2 of your messages') }
  ])
  expect(
    s.db.db
      .prepare(
        "SELECT json_extract(payload,'$.notice.requestId') AS id FROM federation_relay_items WHERE direction='to_home' ORDER BY sequence"
      )
      .all()
  ).toEqual([{ id: 'msg_p2' }, { id: 'msg_p3' }])
})

it('keeps an unresolved group for retry while other senders and consumed offers settle', async () => {
  const s = setup()
  const from = `dispatch:${s.dispatch('term_a').id}`
  const other = `dispatch:${s.dispatch('term_b').id}`
  s.live.set(from, 'a')
  s.live.set(other, 'b')
  const held = s.mail(from)
  s.mail(from)
  s.mail(other)
  const consumed = s.mail(other)
  s.db.reserveStructuredMailSend({
    mailbox_handle: s.mailbox,
    message_id: consumed.id,
    operation_id: 'taken',
    session_id: id,
    minted_at_ms: 1
  })
  s.db.markAsRead([consumed.id], { kind: 'orca' })
  const resolve = s.deps.terminals.resolveTerminal
  s.deps.terminals.resolveTerminal = (h) => {
    if (h === from) {
      throw new Error('temporarily unavailable')
    }
    return resolve(h)
  }
  await s.delete()
  expect(s.db.getMessageById(held.id)?.read).toBe(0)
  expect(s.wakes).toEqual([other])
  expect(s.db.getStructuredMailSendMailboxes()).toEqual([])
  s.deps.terminals.resolveTerminal = resolve
  expect(await s.retries.get(`chat:${id}`)!()).toBe(false)
  expect(s.db.getUnreadMessages(from)).toMatchObject([
    { body: expect.stringContaining('2 of your messages') }
  ])
  expect(s.wakes).toEqual([other, from])
})

it('retries a failed threaded wake by committed id without writing another notice', async () => {
  const s = setup()
  const d = s.dispatch('term_a')
  const from = `dispatch:${d.id}`
  s.live.set(from, 'a')
  s.db.createQuestion({
    runId: s.run.id,
    dispatchId: d.id,
    askerHandle: 'term_a',
    question: 'Review?'
  })
  s.deps.reports.notify = () => {
    throw new Error('lost wake')
  }
  await s.delete()
  const [notice] = s.db.getUnreadMessages(from)
  expect(notice?.type).toBe('status')
  const retry = s.retries.get(notice!.id)!
  s.deps.reports.notify = (_h, _t, key) => {
    s.wakes.push(key!)
  }
  await retry()
  expect(s.wakes).toEqual([notice!.id])
  s.db.markAsDelivered([notice!.id], from)
  expect(await retry()).toBe(false)
  expect(s.db.getUnreadMessages(from)).toHaveLength(1)
})

it('limits unbound cleanup to the old offer and leaves a new reader alone', async () => {
  const s = setup()
  s.db.unbindOtherRunsForCoordinator({ orcaSessionId: id, terminalHandle: null, paneKey: null }, '')
  const old = s.mail('term_old')
  const unrelated = s.mail('term_other')
  s.db.reserveStructuredMailSend({
    mailbox_handle: s.mailbox,
    message_id: old.id,
    operation_id: 'old',
    session_id: id,
    minted_at_ms: 1
  })
  await s.delete()
  expect(s.db.getMessageById(old.id)?.read).toBe(1)
  expect(s.db.getMessageById(unrelated.id)?.read).toBe(0)
  expect(s.db.getStructuredMailSendMailboxes()).toEqual([])
})
