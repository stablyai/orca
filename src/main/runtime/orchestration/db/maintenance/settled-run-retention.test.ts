import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { OrchestrationDb } from '../orchestration-db'
import {
  settleWorkerRestUnreported,
  writeWorkerPresence
} from '../worker-presence/worker-presence-store'
import {
  deleteExpiredOrchestrationRows,
  EXPIRED_ROW_SWEEPS,
  listRetiredRunCandidates
} from './settled-run-retention'
import { deleteRetiredRun, retireSettledRun, type RunPartyLiveness } from './settled-run-retirement'
import { unavailableAgentUsage } from '../../../../usage/agent-window/agent-window-usage'
import { hasSavedSleepingPane } from './settled-run-pane-liveness'
import { readWorkerDispatchUsage } from '../../workers/usage/worker-dispatch-usage'
import { writeWorkerDispatchUsage } from '../../workers/usage/worker-dispatch-usage-write'
import { OrchestrationDbMaintenance } from './orchestration-db-maintenance'
// Maintenance loads these on demand, which a busy machine can take seconds over.
import './settled-chat-output-copy-prune'
import './settled-run-retirement-holds'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'

const LONG_AGO = '2000-01-01 00:00:00'
const PANE_LEAF = '11111111-1111-4111-8111-111111111111'
const nobodyIsLive: RunPartyLiveness = {
  isLiveHandle: () => false,
  isLivePane: () => false,
  waitedMailboxes: () => []
}
const liveHandle = (live: string): RunPartyLiveness => ({
  ...nobodyIsLive,
  isLiveHandle: (handle) => handle === live
})

describe('settled Run retention', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  function count(sql: string, ...params: string[]): number {
    return Number(db!.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params)?.n)
  }

  function expireRows(): void {
    for (let sweep = 0; sweep < EXPIRED_ROW_SWEEPS; sweep++) {
      for (let after: number | null = 0; after !== null;) {
        after = deleteExpiredOrchestrationRows(db!, sweep, after, 2)
      }
    }
  }

  function ageEveryTimestamp(): void {
    const tables = db!.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name))
    for (const table of tables) {
      for (const column of db!.db.prepare(`PRAGMA table_info(${table})`).all()) {
        const name = String(column.name)
        if (name.endsWith('_at')) {
          db!.db.exec(`UPDATE ${table} SET ${name} = '${LONG_AGO}' WHERE ${name} IS NOT NULL`)
        }
      }
    }
  }

  function createRunWithWorker(objective: string, leaf = PANE_LEAF) {
    db ??= new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective,
      coordinatorHandle: `term_${objective}`,
      coordinatorPaneKey: `tab_${objective}:${leaf}`
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { worktree: 'current' },
      runtimeEpoch: 'runtime_1',
      federation: {
        environmentId: 'environment_1',
        environmentName: 'Windows',
        peerFingerprint: 'peer_1',
        protocolVersion: 1
      },
      mutationReceipt: {
        callerFingerprint: 'caller_1',
        requestId: `request_${objective}`,
        method: 'orchestration.workerStart',
        payloadHash: 'hash_1'
      }
    })
    const dispatchId = started.dispatch.id
    db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: `run:${run.id}`,
      subject: 'done'
    })
    db.questions.createQuestion({
      runId: run.id,
      dispatchId,
      askerHandle: 'worker',
      question: 'Continue?'
    })
    db.relayQueue.enqueueFederationRelay({
      dispatchId,
      direction: 'to_home',
      kind: 'question',
      payload: '{}',
      messageId: `question_${objective}`,
      remoteQuestion: true
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, ownership_state, release_state)
         VALUES (?, ?, ?, ?, 'released', 'released')`
      )
      .run(`resource_${objective}`, dispatchId, dispatchId, `term_worker_${objective}`)
    db.db
      .prepare(
        `INSERT INTO worker_presence (dispatch_id, presence, generation, report)
         VALUES (?, 'resting', 1, '{"from":"worker","reason":"finished"}')`
      )
      .run(dispatchId)
    return { run, task, dispatchId }
  }

  function settle(runId: string): void {
    db!.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(runId)
    db!.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(runId)
    db!.db
      .prepare(
        `UPDATE worker_dispatches SET state = 'succeeded'
         WHERE dispatch_id IN (SELECT id FROM dispatch_contexts WHERE run_id = ?)`
      )
      .run(runId)
    db!.db.prepare("UPDATE question_threads SET status = 'answered' WHERE run_id = ?").run(runId)
    db!.db
      .prepare(
        `UPDATE remote_questions SET status = 'answered'
         WHERE dispatch_id IN (SELECT id FROM dispatch_contexts WHERE run_id = ?)`
      )
      .run(runId)
    db!.db
      .prepare(
        `UPDATE federation_relay_items SET acked_at = datetime('now')
         WHERE dispatch_id IN (SELECT id FROM dispatch_contexts WHERE run_id = ?)`
      )
      .run(runId)
  }

  it('deletes a settled Run with every row it owns and keeps a live one', () => {
    const settled = createRunWithWorker('settled')
    const live = createRunWithWorker('live')
    settle(settled.run.id)
    ageEveryTimestamp()

    expect(listRetiredRunCandidates(db!, '', 10).candidates).toContain(settled.run.id)
    expect(deleteRetiredRun(db!, live.run.id, nobodyIsLive)).toBe(false)
    expect(deleteRetiredRun(db!, settled.run.id, nobodyIsLive)).toBe(true)

    expect(db!.runs.getRun(settled.run.id)).toBeUndefined()
    expect(count('tasks WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('messages WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('question_threads WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('run_coordinator_handles WHERE run_id = ?', settled.run.id)).toBe(0)
    for (const table of [
      'dispatch_contexts WHERE id = ?',
      'worker_dispatches WHERE dispatch_id = ?',
      'federated_dispatches WHERE dispatch_id = ?',
      'worker_terminal_resources WHERE owner_dispatch_id = ?',
      'remote_questions WHERE dispatch_id = ?',
      'federation_relay_items WHERE dispatch_id = ?',
      'worker_presence WHERE dispatch_id = ?'
    ]) {
      expect(count(table, settled.dispatchId)).toBe(0)
    }
    expect(count('removed_orchestration_work')).toBe(0)

    expect(db!.runs.getRun(live.run.id)).toBeDefined()
    expect(db!.tasks.getTask(live.task.id)).toBeDefined()
    expect(db!.workerDispatches.getWorkerDispatch(live.dispatchId)).toBeDefined()
    expect(count('worker_terminal_resources WHERE owner_dispatch_id = ?', live.dispatchId)).toBe(1)
    expect(count('worker_presence WHERE dispatch_id = ?', live.dispatchId)).toBe(1)
  })

  it('keeps the usage of a retired Dispatch for 30 days, counted once', () => {
    const { run, dispatchId } = createRunWithWorker('used')
    // The sweep's clock.
    const now = Number(db!.db.prepare("SELECT strftime('%s', 'now') * 1000 AS ms").get()?.ms)
    const reported = () => readWorkerDispatchUsage(db!, { now })
    settle(run.id)
    ageEveryTimestamp()
    const usage = { agent: 'claude', resumed: false, usage: { status: 'known', inputTokens: 7 } }
    db!.db
      .prepare(
        "UPDATE dispatch_contexts SET usage = ?, completed_at = datetime('now', '-29 days') WHERE id = ?"
      )
      .run(JSON.stringify(usage), dispatchId)
    expect(reported()).toEqual([usage])

    expect(deleteRetiredRun(db!, run.id, nobodyIsLive)).toBe(true)
    expect(count('dispatch_contexts WHERE id = ?', dispatchId)).toBe(0)
    expireRows()
    expect(reported()).toEqual([usage])

    db!.db.exec("UPDATE worker_usage_history SET completed_at = datetime('now', '-31 days')")
    expect(reported()).toEqual([])
    expireRows()
    expect(count('worker_usage_history')).toBe(0)
  })

  describe('the first retirement after a start', () => {
    async function startMaintenance(
      recordUsage: (db: OrchestrationDb, dispatchId: string) => Promise<unknown>
    ) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { run, dispatchId } = createRunWithWorker('unrecorded')
      settle(run.id)
      ageEveryTimestamp()
      db!.db.exec("UPDATE dispatch_contexts SET completed_at = datetime('now', '-2 days')")
      const record = vi.fn(() => recordUsage(db!, dispatchId))
      const maintenance = new OrchestrationDbMaintenance(
        db!,
        () => true,
        nobodyIsLive,
        undefined,
        undefined,
        undefined,
        record
      )
      maintenance.start()
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1), 4_000)
      const kept = () => count('dispatch_contexts WHERE id = ?', dispatchId)
      return { maintenance, kept, retired: () => vi.waitFor(() => expect(kept()).toBe(0), 4_000) }
    }

    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('comes after a usage pass, so the report keeps what that pass recorded', async () => {
      const usage = {
        agent: 'claude',
        resumed: false,
        usage: unavailableAgentUsage(0, 'claude', 'no_matching_session', 'seeded')
      }
      const { maintenance, retired } = await startMaintenance(async (opened, dispatchId) =>
        writeWorkerDispatchUsage(opened, dispatchId, usage)
      )
      await retired()
      expect(readWorkerDispatchUsage(db!, { now: Date.now() })).toEqual([usage])
      await maintenance.stop()
    })

    it('still runs when that pass fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { maintenance, retired } = await startMaintenance(async () => {
        throw new Error('usage store unavailable')
      })
      await retired()
      expect(warn).toHaveBeenCalledTimes(1)
      await maintenance.stop()
    })

    it('still runs when that pass hangs', async () => {
      const { maintenance, kept, retired } = await startMaintenance(() => new Promise(() => {}))
      expect(kept()).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      await retired()
      await maintenance.stop()
    })
  })

  it('stops retiring a Run whose coordinator pane comes back between pages', () => {
    const { run } = createRunWithWorker('reattached')
    for (let n = 0; n < 200; n++) {
      db!.messages.insertMessage({
        runId: run.id,
        from: 'worker',
        to: `run:${run.id}`,
        subject: `m${n}`
      })
    }
    settle(run.id)
    ageEveryTimestamp()
    let paneLive = false
    const steps = retireSettledRun(db!, run.id, {
      ...nobodyIsLive,
      isLivePane: (paneKey) => paneLive && paneKey === `tab_reattached:${PANE_LEAF}`
    })
    let step = steps.next()
    while (!step.done && count('messages WHERE run_id = ?', run.id) === 201) {
      step = steps.next()
    }
    paneLive = true
    while (!step.done) {
      step = steps.next()
    }

    expect(step.value).toBe(false)
    expect(db!.runs.getRun(run.id)).toBeDefined()
    expect(count('messages WHERE run_id = ?', run.id)).toBeGreaterThan(0)
  })

  it('keeps a Run and its new gate when a gate opens between pages', () => {
    const { run, task } = createRunWithWorker('gated')
    for (let n = 0; n < 200; n++) {
      db!.messages.insertMessage({
        runId: run.id,
        from: 'worker',
        to: `run:${run.id}`,
        subject: `m${n}`
      })
    }
    settle(run.id)
    ageEveryTimestamp()
    const steps = retireSettledRun(db!, run.id, nobodyIsLive)
    let step = steps.next()
    while (!step.done && count("worker_terminal_resources WHERE id = 'resource_gated'") === 1) {
      step = steps.next()
    }
    db!.decisionGates.createGate({ taskId: task.id, question: 'Ship it?' })
    while (!step.done) {
      step = steps.next()
    }

    expect(step.value).toBe(false)
    expect(db!.runs.getRun(run.id)).toBeDefined()
    expect(count("decision_gates WHERE run_id = ? AND status = 'pending'", run.id)).toBe(1)
  })

  it('keeps a settled Run while a gone report is owed', () => {
    const { run, dispatchId } = createRunWithWorker('owed')
    settle(run.id)
    ageEveryTimestamp()
    const retiring = retireSettledRun(db!, run.id, nobodyIsLive)
    let step = retiring.next()
    expect(step.done).toBe(false)
    writeWorkerPresence(db!, dispatchId, {
      presence: 'gone',
      generation: 2,
      fence: 'exit:owed',
      report: '{"from":"worker","reason":"exited","legacyStopKey":"gone"}',
      reportedGeneration: null,
      reportedMailCount: null
    })
    while (!step.done) {
      step = retiring.next()
    }

    expect(step.value).toBe(false)
    expect(deleteRetiredRun(db!, run.id, nobodyIsLive)).toBe(false)
    settleWorkerRestUnreported(db!, dispatchId)
    expect(deleteRetiredRun(db!, run.id, nobodyIsLive)).toBe(true)
  })

  it('keeps a settled Run while its coordinator, a reader of its unread mail or its worker terminal is live', () => {
    const { run } = createRunWithWorker('bound')
    db!.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: 'term_reader',
      subject: 'note'
    })
    settle(run.id)
    ageEveryTimestamp()

    expect(deleteRetiredRun(db!, run.id, liveHandle('term_bound'))).toBe(false)
    expect(deleteRetiredRun(db!, run.id, liveHandle(`run:${run.id}`))).toBe(false)
    expect(
      deleteRetiredRun(db!, run.id, {
        ...nobodyIsLive,
        isLivePane: (paneKey) => paneKey === `tab_bound:${PANE_LEAF}`
      })
    ).toBe(false)
    expect(deleteRetiredRun(db!, run.id, liveHandle('term_reader'))).toBe(false)
    expect(deleteRetiredRun(db!, run.id, liveHandle('term_worker_bound'))).toBe(false)
    expect(db!.runs.getRun(run.id)).toBeDefined()
    expect(deleteRetiredRun(db!, run.id, nobodyIsLive)).toBe(true)
  })

  function askChatDirectly(ownership: 'owned' | 'external') {
    const { run, dispatchId } = createRunWithWorker('asking')
    const { message } = db!.questions.createQuestion({
      runId: run.id,
      dispatchId,
      askerHandle: 'worker',
      question: 'Slot A or B?',
      to: 'term_sender',
      outsideRun: true
    })
    db!.db
      .prepare(
        "UPDATE worker_terminal_resources SET ownership_state = ?, release_state = 'not_requested'"
      )
      .run(ownership)
    ageEveryTimestamp()
    expect(message.run_id).not.toBe(run.id)
    return message
  }

  it('keeps direct mail until the worker that asked in it is released, also after new tasks', () => {
    const message = askChatDirectly('owned')
    expect(deleteRetiredRun(db!, message.run_id, nobodyIsLive)).toBe(false)

    for (const toDispatchId of ['ctx_second', 'ctx_third']) {
      db!.workerTerminals.transferWorkerTerminalResourceStatement({
        resourceId: 'resource_asking',
        toDispatchId,
        terminalHandle: 'term_worker_asking',
        paneKey: `tab_asking:${PANE_LEAF}`,
        processIncarnation: 'process_1',
        hostScope: null
      })
      expect(deleteRetiredRun(db!, message.run_id, nobodyIsLive)).toBe(false)
    }
    expect(db!.inbox.getMessageById(message.id)).toBeDefined()

    db!.db.exec(
      "UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released'"
    )
    expect(deleteRetiredRun(db!, message.run_id, nobodyIsLive)).toBe(true)
  })

  it('keeps direct mail for 30 days when the asking worker is a chat that was already open', () => {
    const message = askChatDirectly('external')
    db!.db.exec("UPDATE question_threads SET created_at = datetime('now', '-3 days')")
    expect(deleteRetiredRun(db!, message.run_id, nobodyIsLive)).toBe(false)

    db!.db.exec("UPDATE question_threads SET created_at = datetime('now', '-31 days')")
    expect(deleteRetiredRun(db!, message.run_id, nobodyIsLive)).toBe(true)
  })

  it('keeps a settled Run whose worker terminal still has an armed auto-release', () => {
    const { run } = createRunWithWorker('armed')
    settle(run.id)
    ageEveryTimestamp()
    db!.db.prepare('UPDATE worker_terminal_resources SET auto_release_at = ?').run(LONG_AGO)

    expect(deleteRetiredRun(db!, run.id, nobodyIsLive)).toBe(false)
    expect(db!.runs.getRun(run.id)).toBeDefined()
  })

  it('keeps a settled Run when its coordinator pane has a saved sleeping-agent record', () => {
    const MOVED_LEAF = '22222222-2222-4222-8222-222222222222'
    const saved = createRunWithWorker('saved')
    const moved = createRunWithWorker('moved', MOVED_LEAF)
    const unrecorded = createRunWithWorker('unrecorded', '33333333-3333-4333-8333-333333333333')
    for (const { run } of [saved, moved, unrecorded]) {
      settle(run.id)
    }
    ageEveryTimestamp()
    const slept = (paneKey: string): SleepingAgentSessionRecord => ({
      paneKey,
      worktreeId: 'wt-1',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-a' },
      prompt: '',
      state: 'done',
      capturedAt: 200,
      updatedAt: 200
    })
    const savedKey = `tab_saved:${PANE_LEAF}`
    // Dragging a pane to another tab re-keys its record under the new tab.
    const movedKey = `tab_elsewhere:${MOVED_LEAF}`
    const store: Parameters<typeof hasSavedSleepingPane>[0] = {
      getAllWorkspaceSessionPartitionIds: () => ['local', 'ssh:host'],
      getWorkspaceSession: (hostId) =>
        hostId === 'ssh:host'
          ? {
              ...getDefaultWorkspaceSession(),
              sleepingAgentSessionsByPaneKey: {
                [savedKey]: slept(savedKey),
                [movedKey]: slept(movedKey)
              }
            }
          : getDefaultWorkspaceSession()
    }
    const liveness = {
      ...nobodyIsLive,
      isLivePane: (paneKey: string) => hasSavedSleepingPane(store, paneKey)
    }

    expect(deleteRetiredRun(db!, saved.run.id, liveness)).toBe(false)
    expect(db!.runs.getRun(saved.run.id)).toBeDefined()
    expect(deleteRetiredRun(db!, moved.run.id, liveness)).toBe(false)
    expect(db!.runs.getRun(moved.run.id)).toBeDefined()
    expect(deleteRetiredRun(db!, unrecorded.run.id, liveness)).toBe(true)
  })

  it('deletes acknowledged relay items past the window except the newest of each stream', () => {
    const { dispatchId } = createRunWithWorker('relay')
    for (const messageId of ['status_2', 'status_3', 'status_4']) {
      db!.relayQueue.enqueueFederationRelay({
        dispatchId,
        direction: 'to_home',
        kind: 'status',
        payload: '{}',
        messageId
      })
    }
    db!.db
      .prepare('UPDATE federation_relay_items SET acked_at = ? WHERE sequence < 4')
      .run(LONG_AGO)
    db!.db
      .prepare("UPDATE federation_relay_items SET acked_at = datetime('now') WHERE sequence = 3")
      .run()

    expireRows()

    expect(
      db!.relayReports
        .listFederationRelay({ dispatchId, direction: 'to_home', afterSequence: 0 })
        .map((item) => item.sequence)
    ).toEqual([3, 4])

    db!.db.prepare('UPDATE federation_relay_items SET acked_at = ?').run(LONG_AGO)
    expireRows()

    expect(
      db!.relayReports
        .listFederationRelay({ dispatchId, direction: 'to_home', afterSequence: 0 })
        .map((item) => item.sequence)
    ).toEqual([4])
  })

  it('prunes old dropped bot_requests, orphaned outcomes, and transient pending notices while preserving answered and active rows', () => {
    const { dispatchId } = createRunWithWorker('dl')
    const run = (sql: string, ...args: (string | number | null)[]) =>
      db!.db.prepare(sql).run(...args)
    const insertReq = (
      id: string,
      read: 0 | 1,
      outcome?: 'answered' | 'dropped',
      extra: { recent?: boolean; awaiting?: 1; notice?: boolean; linked?: boolean } = {}
    ) => {
      db!.messages.insertMessage({ id, from: 'bot:a', to: 'bot:b', type: 'handoff', subject: id })
      if (read) {
        run('UPDATE messages SET read = 1 WHERE id = ?', id)
      }
      run(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, created_at, awaiting)
         VALUES (?, 'root', 'bot-a', 'bot-b', 'handoff', 0, '{}', ?, ?)`,
        id,
        LONG_AGO,
        extra.awaiting ?? null
      )
      if (outcome) {
        const at = extra.recent ? "datetime('now')" : `'${LONG_AGO}'`
        run(
          `INSERT INTO bot_request_outcomes (message_id, outcome, recorded_at) VALUES (?, ?, ${at})`,
          id,
          outcome
        )
      }
      if (extra.notice) {
        run(
          'INSERT INTO bot_request_pending_notices (message_id, noticed_at) VALUES (?, ?)',
          id,
          LONG_AGO
        )
      }
      if (extra.linked) {
        run('UPDATE dispatch_contexts SET for_message_id = ? WHERE id = ?', id, dispatchId)
      }
    }

    insertReq('old-dropped-read', 1, 'dropped', { notice: true })
    db!.db.exec(
      `INSERT INTO bot_request_outcomes (message_id, outcome, recorded_at) VALUES ('orphan-outcome', 'dropped', '${LONG_AGO}')`
    )
    insertReq('old-answered', 1, 'answered', { notice: true })
    insertReq('old-unsettled', 0, undefined, { notice: true })
    insertReq('old-dropped-unread', 0, 'dropped')
    insertReq('old-dropped-awaiting', 1, 'dropped', { awaiting: 1 })
    insertReq('old-dropped-dispatched', 1, 'dropped', { linked: true })
    insertReq('recent-dropped', 1, 'dropped', { recent: true })

    // Sent to a paired computer: its mail is there, and no card here shows it.
    run(
      `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, created_at)
       VALUES ('old-paired', 'root', 'bot-a', 'bot:b', 'handoff', 1, '{"peerConversation":"peerconv_1"}', ?)`,
      LONG_AGO
    )

    expireRows()

    const ids = (t: string) =>
      db!.db
        .prepare(`SELECT message_id FROM ${t} ORDER BY message_id`)
        .all()
        .map((r) => String(r.message_id))
    const preserved = [
      'old-answered',
      'old-dropped-awaiting',
      'old-dropped-dispatched',
      'old-dropped-unread',
      'recent-dropped'
    ]
    expect(ids('bot_requests')).toEqual([...preserved, 'old-unsettled'].sort())
    expect(ids('bot_request_outcomes')).toEqual(preserved)
    expect(ids('bot_request_pending_notices')).toEqual(['old-unsettled'])
  })
})
