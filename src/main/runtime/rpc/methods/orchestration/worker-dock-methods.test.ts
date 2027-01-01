import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../core'
import type { RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import { ORCHESTRATION_WORKER_DOCK_METHODS } from './worker-dock-methods'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'

// The worker's own process is the only fake: fence and settle run on the real database, and each
// stop that got past the fence counts one kill.
const kills = vi.hoisted(() => vi.fn<(dispatchId: string) => void>())
// Holds a stop between its kill and its settle, so a second press arrives while it is in flight.
const processExit = vi.hoisted(() => ({ wait: (): Promise<void> => Promise.resolve() }))
vi.mock('./worker/stop/single-worker-stop', () => ({
  stopSingleWorker: async (
    runtime: { parts: { orchestration: { getOrchestrationDb: () => OrchestrationDb } } },
    dispatchId: string
  ) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const begun = db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')
    if (begun.disposition !== 'stopping') {
      return { dispatchId, state: 'stopped', alreadySettled: true, processAction: 'none' }
    }
    kills(dispatchId)
    await processExit.wait()
    db.workerStops.settleWorkerStop(dispatchId)
    return {
      dispatchId,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'closed_agent_terminal'
    }
  }
}))
vi.mock('./worker/release/worker-bound-terminal-close', () => ({
  closeStoppedWorkerTerminals: async () => {}
}))

const databases: OrchestrationDb[] = []
afterEach(() => {
  processExit.wait = () => Promise.resolve()
  for (const db of databases.splice(0)) {
    db.close()
  }
})

it('refuses stop or acknowledgment from the CLI, an agent, or a paired client that is not a person', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const callers: (RpcCallerIdentity | undefined)[] = [
    undefined,
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'paired-desktop' },
    { kind: 'paired-device', deviceId: 'paired-agent', agent: true }
  ]
  const params = {
    party: 'orca_session_id:11111111-1111-4111-8111-111111111111',
    dispatch: 'ctx_unknown',
    requestId: 'stop-request',
    settlements: [],
    acknowledged: true
  }
  for (const caller of callers) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only need the DB after the caller guard.
    const ctx = {
      runtime: {
        parts: { orchestration: { getOrchestrationDb: () => db } }
      },
      caller
    } as RpcContext
    for (const method of ORCHESTRATION_WORKER_DOCK_METHODS) {
      if (
        method.name === 'orchestration.workerDockStop' ||
        method.name === 'orchestration.workerDockAcknowledge'
      ) {
        await expect(async () => method.handler(params, ctx)).rejects.toMatchObject({
          code: 'owner_required'
        })
      }
    }
  }
})

type OwnerParams = {
  party: string
  dispatch: string
  requestId: string
  settlements: { dispatchId: string; settlement: string }[]
  acknowledged: boolean
}

const ownerParams: OwnerParams = {
  party: 'orca_session_id:11111111-1111-4111-8111-111111111111',
  dispatch: 'ctx_unknown',
  requestId: 'stop-request',
  settlements: [],
  acknowledged: true
}

/** Runs a dock owner action as the given caller. */
async function ownerAction(
  name: 'orchestration.workerDockAcknowledge' | 'orchestration.workerDockStop',
  ctx: RpcContext,
  params: OwnerParams = ownerParams
): Promise<unknown> {
  for (const method of ORCHESTRATION_WORKER_DOCK_METHODS) {
    if (method.name === 'orchestration.workerDockAcknowledge' && method.name === name) {
      return method.handler(params, ctx)
    }
    if (method.name === 'orchestration.workerDockStop' && method.name === name) {
      return method.handler(params, ctx)
    }
  }
  throw new Error(name)
}

function ownerContext(db: OrchestrationDb, ctx: Partial<RpcContext>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only need the DB after the caller guard.
  return {
    runtime: {
      parts: { orchestration: { getOrchestrationDb: () => db } }
    },
    ...ctx
  } as RpcContext
}

it("refuses to stop or clear a paired server's own Dispatch from the dock", async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const dispatchId = 'ctx_remote_owned'
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id)
       VALUES (?, 'peerconv_1', 'run_remote', 'env_server', 'task_remote')`
    )
    .run(dispatchId)
  const ctx = ownerContext(db, {
    caller: { kind: 'paired-device', deviceId: 'paired-phone' },
    clientKind: 'mobile'
  })
  await expect(
    ownerAction('orchestration.workerDockStop', ctx, { ...ownerParams, dispatch: dispatchId })
  ).rejects.toMatchObject({ code: 'remote_owner_actions_unsupported' })
  await expect(
    ownerAction('orchestration.workerDockAcknowledge', ctx, {
      ...ownerParams,
      settlements: [{ dispatchId, settlement: 'remote' }]
    })
  ).rejects.toMatchObject({ code: 'remote_owner_actions_unsupported' })
})

it('lets a person on a paired window or phone Clear and Stop from the dock', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const people: Partial<RpcContext>[] = [
    {
      caller: { kind: 'paired-device', deviceId: 'paired-desktop' },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    },
    {
      caller: { kind: 'paired-device', deviceId: 'paired-phone' },
      clientKind: 'mobile'
    }
  ]
  for (const person of people) {
    const ctx = ownerContext(db, person)
    await expect(ownerAction('orchestration.workerDockAcknowledge', ctx)).resolves.toEqual({
      acknowledged: true
    })
    // Past the owner check: the unknown worker is what refuses it.
    await expect(ownerAction('orchestration.workerDockStop', ctx)).rejects.toMatchObject({
      code: 'dispatch_not_found'
    })
  }
})

it("refuses an agent's or a paired Orca's call even when it says it is a person's window", async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const agents: Partial<RpcContext>[] = [
    {
      caller: { kind: 'paired-device', deviceId: 'paired-agent', agent: true },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    },
    {
      caller: { kind: 'paired-device', deviceId: 'paired-orca' },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read.
      orchestrationCaller: {} as RpcContext['orchestrationCaller']
    }
  ]
  for (const agent of agents) {
    const ctx = ownerContext(db, agent)
    for (const name of [
      'orchestration.workerDockAcknowledge',
      'orchestration.workerDockStop'
    ] as const) {
      await expect(ownerAction(name, ctx)).rejects.toMatchObject({
        code: 'owner_required'
      })
    }
  }
})

it('stops a worker once for a double-clicked and then retried dock Stop', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET creator_orca_session_id = '11111111-1111-4111-8111-111111111111' WHERE id = ?"
    )
    .run(dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  const ctx = ownerContext(db, {
    caller: { kind: 'paired-device', deviceId: 'paired-phone' },
    clientKind: 'mobile'
  })
  const press = (requestId: string) =>
    ownerAction('orchestration.workerDockStop', ctx, {
      ...ownerParams,
      dispatch: dispatch.id,
      requestId
    })

  let exit!: () => void
  processExit.wait = () => new Promise<void>((resolve) => (exit = resolve))
  const presses = Promise.all([press('click-1'), press('click-2')])
  await vi.waitFor(() => expect(kills).toHaveBeenCalled())
  exit()
  const [first, second] = await presses
  const retried = await press('click-1')

  expect(kills).toHaveBeenCalledTimes(1)
  expect(first).toMatchObject({ state: 'stopped', alreadySettled: false })
  expect(second).toBe(first)
  expect(retried).toMatchObject({ state: 'stopped', alreadySettled: true })
  expect(db.workerDispatches.getWorkerDispatch(dispatch.id)?.state).toBe('stopped')
})
