import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from './bot-work-runtime'
import { openRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../runtime/orchestration/db/remote-owned/remote-placements'
import { recordRemoteDispatchState } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { recordMessageSenderDispatch } from '../runtime/orchestration/db/messages/message-sender-dispatch'
import { botItemActivity, botItemWorkerStopReason } from '../../shared/bots/bot-item-activity'
import { BotItemShowReadSchema } from '../../shared/bots/bot-item-schema'
import { botItemWorkerRow } from '../../shared/bots/bot-item-link-rows'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../shared/bots/bot-items'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

function failedWorker(
  error: string,
  startOptions: { agent?: string } = { agent: 'codex' }
): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Polish the strip' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions
  })
  db.failDispatch(dispatch.id, error, { workerProcessExited: true })
  return dispatch.id
}

function newJoin(): BotItemLinkJoin {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
  const runtime = {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as BotWorkRuntime
  const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
  db.workerStatusListener = (dispatchId, change) =>
    join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
  return join
}

/** A read keeps what it found finished on the turns after it replies. */
async function itemLinkKept(dispatchId: string, join: BotItemLinkJoin) {
  const link = await itemLink(dispatchId, join)
  for (let turn = 0; turn < 2; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  return link
}

async function itemLink(
  dispatchId: string,
  join = newJoin()
): Promise<Extract<BotItemLinkView, { kind: 'dispatch' }>> {
  const reads = await join.readLinkedWorkers([dispatchId])
  const view = join.linkView(
    { itemUid: 'item', kind: 'dispatch', ref: dispatchId, addedEvent: 1 },
    reads.get(dispatchId)
  )
  if (view.kind !== 'dispatch') {
    throw new Error('expected a dispatch link')
  }
  return view
}

describe('item worker links', () => {
  it('carries the agent from the worker record to the start row and accepts a record without it', async () => {
    const join = newJoin()
    const known = await itemLink(failedWorker('Agent exited', { agent: 'claude' }), join)
    const legacy = await itemLink(failedWorker('Agent exited', {}), join)
    const { item, events } = BotItemShowReadSchema.parse({
      item: makeTestBotItem(1, { links: [known, legacy] }),
      events: []
    })

    const started = botItemActivity(item, events).flatMap((entry) =>
      entry.kind === 'worker' && entry.phase === 'started'
        ? [[entry.link.ref, entry.link.agent]]
        : []
    )
    expect(started).toEqual([
      [known.ref, 'claude'],
      [legacy.ref, undefined]
    ])
  })

  it('preserves remote host environment id through link projection, schema parsing and worker row mapping', async () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Same worker title' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' },
      federation: {
        environmentId: 'env_paired_1',
        environmentName: 'Same server name',
        peerFingerprint: 'peer_1',
        protocolVersion: 3
      }
    })
    const remote = await itemLink(dispatch.id)
    const malformed = { ...remote, ref: 'ctx_malformed', hostEnvironmentId: ['env_paired_1'] }
    const { item } = BotItemShowReadSchema.parse({
      item: { ...makeTestBotItem(1), links: [remote, malformed] },
      events: []
    })
    const rows = item.links.flatMap((link) =>
      link.kind === 'dispatch' ? [botItemWorkerRow(link)] : []
    )
    expect(rows).toHaveLength(2)
    expect([rows[0]?.dispatchId, rows[0]?.hostId, rows[0]?.host]).toEqual([
      dispatch.id,
      'runtime:env_paired_1',
      'remote'
    ])
    expect([rows[1]?.dispatchId, rows[1]?.host]).toEqual(['ctx_malformed', undefined])
  })

  it('show the reason the worker strip shows for a worker that stopped without a report', async () => {
    const link = await itemLink(failedWorker('Agent process exited with code 137'))
    expect(link.state).toBe('failed')
    expect(botItemWorkerStopReason(link)).toBe('Agent process exited with code 137')
  })

  it('keep a settled worker until its lineage is written, then follow its new follow-up', async () => {
    const first = failedWorker('Agent process exited with code 1')
    const join = newJoin()
    expect((await itemLinkKept(first, join)).state).toBe('failed')
    const walks = vi.spyOn(db, 'getDispatchContextById')
    expect((await itemLink(first, join)).state).toBe('failed')
    expect(walks).not.toHaveBeenCalled()
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Continue the strip' })
    const { dispatch: next } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      followUpOf: first,
      startOptions: { agent: 'codex' }
    })
    expect((await itemLink(first, join)).latest).toBe(next.id)
  })

  it('show a long report on a kept read, which keeps the read but not the report', async () => {
    const id = failedWorker('Agent process exited with code 1')
    // Past the kept-report budget, so a kept read rereads it from the Task.
    const body = 'x'.repeat(1_100_000)
    db.updateTaskStatus(
      db.getDispatchContextById(id)!.task_id,
      'failed',
      JSON.stringify({ subject: 'Done', body })
    )
    const join = newJoin()
    await itemLinkKept(id, join)
    const walks = vi.spyOn(db, 'getDispatchContextById')
    expect((await itemLink(id, join)).report).toEqual({ subject: 'Done', body })
    expect(walks).not.toHaveBeenCalled()
  })

  it('show a kept worker’s new report once its Task changes', async () => {
    const id = failedWorker('Agent process exited with code 1')
    const join = newJoin()
    expect((await itemLinkKept(id, join)).report).toBeNull()
    db.updateTaskStatus(
      db.getDispatchContextById(id)!.task_id,
      'failed',
      JSON.stringify({ provenance: 'turn_failure', subject: 'Late report', body: null })
    )
    expect((await itemLink(id, join)).report).toEqual({ subject: 'Late report', body: null })
  })

  it('show a kept worker’s report rewritten to the same length', async () => {
    const id = failedWorker('Agent process exited with code 1')
    const taskId = db.getDispatchContextById(id)!.task_id
    const report = (body: string) => JSON.stringify({ subject: 'Done', body })
    db.updateTaskStatus(taskId, 'failed', report(`a${'x'.repeat(100)}a`))
    const join = newJoin()
    await itemLinkKept(id, join)
    db.updateTaskStatus(taskId, 'failed', report(`a${'y'.repeat(100)}a`))
    expect((await itemLink(id, join)).report?.body).toBe(`a${'y'.repeat(100)}a`)
  })

  it('leaves linked workers unknown when off-thread report and reason reads fail', async () => {
    const id = failedWorker('Agent process exited with code 1')
    const join = newJoin()
    const reader = orchestrationReader()
    const originalRead = reader.read.bind(reader)
    vi.spyOn(reader, 'read').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: generic signature of reader.read cannot narrow inside mockImplementation.
      ((dbArg, readName, args, signal) => {
        if (readName === 'linkedWorkerReportsAndReasons') {
          return Promise.reject(new Error('reader busy'))
        }
        return originalRead(dbArg, readName, args, signal)
      }) as typeof reader.read
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reads = await join.readLinkedWorkers([id])
    expect(reads.size).toBe(0)
  })

  it('shows a remote-owned worker’s live state, worker_done report, and follow-up latest', async () => {
    const server = {
      environmentId: 'env_studio',
      name: 'Mac Studio',
      peerFingerprint: 'fp_studio',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const runId = db.createRun({
      objective: 'Remote item work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, server)
    const taskId = 'task_remote_item_1'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'k1',
      create: { spec: 'Run build on Studio' },
      creator: { kind: 'system' },
      originRef: 'bot-item:item_1'
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: 'ctx_remote_1',
      requestKey: 'k1',
      agent: 'codex'
    })
    const join = newJoin()
    const working = await itemLink('ctx_remote_1', join)
    expect(working).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'working',
      host: 'Mac Studio',
      agent: 'codex',
      report: null
    })

    recordRemoteDispatchState(db, 'ctx_remote_1', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    db.settleRemoteAttemptResult({
      taskId,
      dispatchId: 'ctx_remote_1',
      outcome: 'succeeded',
      result: JSON.stringify({ subject: 'Build green', body: 'All tests passed on Mac Studio.' }),
      correctedUnobservedPrompt: false
    })
    const done = await itemLink('ctx_remote_1', join)
    expect(done).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Build green', body: 'All tests passed on Mac Studio.' }
    })

    // A follow-up on the remote server whose Task exists only on the server still shows as latest with its worker_done report.
    adoptRemoteAttempt(db, link, {
      taskId: 'task_server_only_followup',
      dispatchId: 'ctx_remote_followup',
      agent: 'codex',
      earlierDispatchId: 'ctx_remote_1',
      followUpOfDispatchId: 'ctx_remote_1'
    })
    recordRemoteDispatchState(db, 'ctx_remote_followup', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    const msg = db.insertMessage({
      from: 'term_remote_worker',
      to: `run:${runId}`,
      subject: 'Follow-up done',
      body: 'Applied review feedback.',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: 'task_server_only_followup',
        dispatchId: 'ctx_remote_followup',
        outcome: 'succeeded'
      }),
      runId
    })
    recordMessageSenderDispatch(db, msg.id, 'ctx_remote_followup')
    const followed = await itemLink('ctx_remote_1', join)
    expect(followed).toMatchObject({
      ref: 'ctx_remote_1',
      latest: 'ctx_remote_followup',
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Follow-up done', body: 'Applied review feedback.' }
    })
  })
})

describe('an automation link', () => {
  it('carries a live automation’s triggers for its label, and none once it is gone', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an automation link reads no worker state.
    const runtime = {} as unknown as BotWorkRuntime
    const join = new BotItemLinkJoin(
      runtime,
      () => ({ pr: {}, issue: {} }),
      () => [
        {
          id: 'a1',
          name: 'PR o/r#5',
          enabled: true,
          on: [{ id: 't1', source: 'github', event: 'ci_finished', subject: 'o/r#5' }]
        }
      ]
    )
    const view = (ref: string) =>
      join.linkView({ itemUid: 'item', kind: 'automation', ref, addedEvent: 1 }, undefined)
    expect(view('a1')).toEqual({
      kind: 'automation',
      ref: 'a1',
      name: 'PR o/r#5',
      active: true,
      on: [{ source: 'github', event: 'ci_finished', subject: 'o/r#5' }]
    })
    expect(view('gone')).toEqual({ kind: 'automation', ref: 'gone', name: null, active: false })
  })

  it('derives wakesAt from actual wake deadlines while ignoring expiry without a run and schedule sentinels', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an automation link reads no worker state.
    const runtime = {} as unknown as BotWorkRuntime
    const deadline = 1_765_000_000_000
    const nextRun = 1_765_100_000_000
    const join = new BotItemLinkJoin(
      runtime,
      () => ({ pr: {}, issue: {} }),
      () => [
        {
          id: 'reminder',
          name: 'Check usage',
          enabled: true,
          once: { by: deadline },
          ...EVENT_ONLY_SCHEDULE,
          nextRunAt: EVENT_ONLY_SCHEDULE.dtstart
        },
        {
          id: 'event-with-by',
          name: 'Run 47983019896',
          enabled: true,
          on: [{ id: 't1', source: 'github', event: 'workflow_finished', in: ['o/r'] }],
          once: { by: deadline },
          ...EVENT_ONLY_SCHEDULE,
          nextRunAt: EVENT_ONLY_SCHEDULE.dtstart
        },
        {
          id: 'event-no-by',
          name: 'Wait on Slack',
          enabled: true,
          on: [{ id: 't2', source: 'slack', event: 'message' }],
          once: {},
          bot: { botId: 'bot', runsIn: 'new', resultsTo: 'chat' },
          createdAt: 1_764_000_000_000,
          ...EVENT_ONLY_SCHEDULE,
          nextRunAt: EVENT_ONLY_SCHEDULE.dtstart
        },
        {
          id: 'expires-unrun',
          name: 'Wait on Slack without a bot',
          enabled: true,
          on: [{ id: 't4', source: 'slack', event: 'message' }],
          once: {},
          createdAt: 1_764_000_000_000,
          ...EVENT_ONLY_SCHEDULE,
          nextRunAt: EVENT_ONLY_SCHEDULE.dtstart
        },
        {
          id: 'scheduled',
          name: 'Daily check',
          enabled: true,
          dtstart: 1_760_000_000_000,
          nextRunAt: nextRun
        },
        {
          id: 'scheduled-never',
          name: 'No next run',
          enabled: true,
          dtstart: 1_760_000_000_000,
          nextRunAt: 0
        },
        {
          id: 'event-only-recurring',
          name: 'PR watcher',
          enabled: true,
          on: [{ id: 't3', source: 'github', event: 'pr_merged' }],
          ...EVENT_ONLY_SCHEDULE,
          nextRunAt: EVENT_ONLY_SCHEDULE.dtstart
        },
        {
          id: 'disabled',
          name: 'Paused reminder',
          enabled: false,
          once: { by: deadline }
        }
      ]
    )
    const view = (ref: string) =>
      join.linkView({ itemUid: 'item', kind: 'automation', ref, addedEvent: 1 }, undefined)

    expect(view('reminder')).toMatchObject({ active: true, wakesAt: deadline })
    expect(view('event-with-by')).toMatchObject({ active: true, wakesAt: deadline })
    expect(view('event-no-by')).toMatchObject({ active: true, wakesAt: 1_764_604_800_000 })
    expect(view('expires-unrun')).not.toHaveProperty('wakesAt')
    expect(view('scheduled')).toMatchObject({ active: true, wakesAt: nextRun })
    expect(view('scheduled-never')).not.toHaveProperty('wakesAt')
    expect(view('event-only-recurring')).not.toHaveProperty('wakesAt')
    expect(view('disabled')).toEqual({
      kind: 'automation',
      ref: 'disabled',
      name: 'Paused reminder',
      active: false
    })
  })
})
