import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { WORKER_AGENT_STARTING_STAGE } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeHeldMailNotice, observeUnconfirmedWorkerStart } from './unconfirmed-worker-start'
import { observeWorker } from './worker-presence-report'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeTerminalPromptDelivery } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'

describe('a start whose agent was still starting when Orca restarted', () => {
  let db: OrchestrationDb

  afterEach(() => db?.close())

  it('is told to its coordinator by the restart pass', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    const dispatchId = started.dispatch.id
    db.prepareStartingWorkerAuthority({
      dispatchId,
      handle: 'term_worker',
      paneKey: 'tab_worker:11111111-1111-4111-8111-111111111111',
      processIncarnation: 'worker:1',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerStartUnknown(dispatchId, WORKER_AGENT_STARTING_STAGE, 'still starting')

    // The new process holds the earlier process's brief, so only this alert says the start is undecided.
    observeUnconfirmedWorkerStart(
      db,
      dispatchId,
      { surface: 'chat' },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )

    expect(readWorkerPresence(db, dispatchId)).toMatchObject({
      presence: 'resting',
      fence: 'start-unconfirmed'
    })
  })
})

describe('a mailbox notice still in a terminal worker prompt after its Enters', () => {
  let db: OrchestrationDb

  afterEach(() => db?.close())

  const deps = () => ({ getDb: () => db, isWaitingForMail: () => false, notify: () => {} })
  const notice = (newestMessageId: string) => ({
    from: 'term_worker',
    newestMessageId,
    screen: '> notice'
  })

  function localWorker() {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    return { kind: 'local' as const, dispatch }
  }

  const reports = () =>
    db.db
      .prepare('SELECT subject FROM messages WHERE from_handle = ?')
      .all('term_worker')
      .map((row) => String(row?.subject))

  it('is told to its coordinator once per notice', () => {
    const target = localWorker()

    observeHeldMailNotice(db, target, notice('msg_1'), deps())
    observeHeldMailNotice(db, target, notice('msg_1'), deps())

    expect(reports()).toEqual(["Worker's mailbox notice may not have been submitted"])
  })

  it('is not told, and leaves the presence working, once a turn was seen', () => {
    const target = localWorker()
    observeWorker(db, target, { presence: 'working' }, deps())

    observeHeldMailNotice(db, target, notice('msg_1'), deps())

    expect(reports()).toEqual([])
    expect(readWorkerPresence(db, target.dispatch.id)?.presence).toBe('working')
  })

  it("is relayed to a paired server worker's Run home", () => {
    db = new OrchestrationDb(':memory:')
    const target = {
      kind: 'remote' as const,
      attachment: { dispatch_id: 'dsp_remote', task_id: 'task_remote' }
    }

    observeHeldMailNotice(db, target, notice('msg_1'), deps())

    const relayed = db.db
      .prepare('SELECT payload FROM federation_relay_items WHERE dispatch_id = ?')
      .all('dsp_remote')
      .map((row) => JSON.parse(String(row?.payload)).subject)
    expect(relayed).toEqual(["Worker's mailbox notice may not have been submitted"])
  })
})

describe('a live start whose turn began after observation timed out', () => {
  let db: OrchestrationDb

  afterEach(() => db?.close())

  function unobservedStart() {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_worker:11111111-1111-4111-8111-111111111111',
      processIncarnation: 'worker:1',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'no turn start seen')
    const prompt: RuntimeTerminalPromptDelivery = {
      requestId: 'req_1',
      stages: ['input_accepted'],
      provider: 'codex',
      observation: 'supported',
      processIncarnation: 'worker:1',
      generation: 1,
      baselineWorkingSequence: 0,
      submit: { pastedAt: 1_000, enteredAt: 2_000 }
    }
    const runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    const observe = vi
      .spyOn(runtime, 'observeTerminalAgentPrompt')
      .mockResolvedValue({ ...prompt, stages: ['input_accepted', 'turn_started'] })
    return { dispatchId: dispatch.id, prompt, runtime, observe }
  }

  const alerts = () =>
    db.db
      .prepare('SELECT subject FROM messages WHERE from_handle = ?')
      .all('term_worker')
      .map((row) => String(row?.subject))

  it('confirms the start and sends no escalation when the recheck sees the turn', async () => {
    const { dispatchId, prompt, runtime } = unobservedStart()

    await runtime.reportUnconfirmedWorkerStart(dispatchId, { readyAt: 900, prompt })

    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('ready')
    expect(readWorkerPresence(db, dispatchId)?.presence).toBe('working')
    expect(alerts()).toEqual([])
  })

  it('keeps a rest recorded during the recheck and still confirms the start', async () => {
    const { dispatchId, prompt, runtime } = unobservedStart()
    // Another observer reported the stop while the recheck was still waiting.
    observeUnconfirmedWorkerStart(
      db,
      dispatchId,
      { surface: 'terminal', screen: 'idle' },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )

    await runtime.reportUnconfirmedWorkerStart(dispatchId, { readyAt: 900, prompt })

    expect(readWorkerPresence(db, dispatchId)).toMatchObject({
      presence: 'resting',
      fence: 'start-unconfirmed'
    })
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('ready')
    expect(alerts()).toEqual(["Worker's brief may not have been submitted"])
  })

  it('still escalates once when the recheck sees no turn', async () => {
    const { dispatchId, prompt, runtime, observe } = unobservedStart()
    observe.mockResolvedValue({ ...prompt })

    await runtime.reportUnconfirmedWorkerStart(dispatchId, { readyAt: 900, prompt })

    expect(readWorkerPresence(db, dispatchId)).toMatchObject({
      presence: 'resting',
      fence: 'start-unconfirmed'
    })
    expect(alerts()).toEqual(["Worker's brief may not have been submitted"])
  })
})
