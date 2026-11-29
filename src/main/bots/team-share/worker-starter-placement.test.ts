// Whose a worker in a shared agent's Home is, stamped once as its Run starts: the owner's own work
// keeps today's tab in his list, a teammate's lands in their own workspace, and a starter Orca
// cannot name gets no tab. Never read later from what is still around.
import { afterEach, expect, it } from 'vitest'
import { createExistingWorktreeWorkerTerminal } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { startingDispatchCreator } from '../../runtime/rpc/methods/orchestration/runs/dispatch-creator'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { workerTabPerson } from './chat-tab-person'
import { hostChatsOf, sessionCreator, startWorker } from './home-worker-start.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { O, rig, SCOPE, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

/** The four ways a Run starts with no chat of the Home's naming its person, by `scope`'s caller. */
async function fourStarts(r: Rig, scope: RpcCallerScope | undefined, desk: string) {
  startTerminalsOnTheHost(r)
  // A CLI call with no --from.
  const cli = await startWorker(r, { kind: 'system' }, r.home, scope)
  // The coordinator loop: a system root carrying the starter its Run was stamped with.
  const run = r.runtime.getOrchestrationDb().createCoordinatorRun({
    spec: 'loop',
    coordinatorHandle: 'coordinator',
    starter: startingDispatchCreator(r.runtime, undefined, undefined, scope).starter
  })
  const loop = await startWorker(
    r,
    { kind: 'system', ...(run.starter_person ? { starter: run.starter_person } : {}) },
    r.home
  )
  // A chat in another workspace, created by this caller.
  const elsewhere = await startWorker(
    r,
    sessionCreator(scope ? await r.create('mate-desk') : O),
    r.home,
    scope
  )
  // A terminal that started the Run and is gone by the time its worker is read.
  const terminal = await openTerminal(r, desk)
  const creator: DispatchCreator = { kind: 'terminal', handle: terminal.terminal }
  const closed = await startWorker(r, creator, r.home, scope)
  await r.runtime.onPtyExit(terminal.ptyId, 0)
  r.runtime['terminalIdentity'].removePty(terminal.ptyId)
  return [cli, loop, elsewhere, closed].map((worker) => worker.sessionId)
}

it('keeps the owner’s own workers in his list, as before teammates: CLI, loop, elsewhere, closed terminal', async () => {
  const r = await rig({ home: 'other' })
  const workers = await fourStarts(r, undefined, 'owner-desk')

  expect(await hostChatsOf(r, r.home)).toEqual(workers)
  expect(r.mine().chats).toEqual([])
  for (const worker of workers) {
    expect(r.runtime.chatTabPersonOf(worker)).toBe('owner')
    expect(r.host.isSessionTabVisible(worker)).toBe(true)
  }
})

it('lands a teammate’s workers in their own workspace: CLI, loop, elsewhere, closed terminal', async () => {
  const r = await rig({ home: 'other' })
  const workers = await fourStarts(r, SCOPE, 'mate-desk')

  expect(await hostChatsOf(r, r.home)).toEqual([])
  expect(r.mine().chats).toEqual(workers)
  for (const worker of workers) {
    expect(r.runtime.chatTabPersonOf(worker)).toBe(
      `teammate:${TEAMMATE.botId}:${TEAMMATE.accountId}`
    )
  }
})

it('gives a worker no tab when Orca cannot name who started it', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  // A starting terminal Orca cannot place as the Run starts.
  const unknown = await startWorker(r, { kind: 'terminal', handle: 'term_unknown' }, r.home)

  expect(await hostChatsOf(r, r.home)).toEqual([])
  expect(r.mine().chats).toEqual([])
  expect(r.host.isSessionTabVisible(unknown.sessionId)).toBe(false)
  // No Dispatch at all is no one's too; a terminal worker for no one opens nowhere.
  expect(workerTabPerson(r.runtime.bots.list(), undefined, r.home)).toBe('no-one')
  await expect(
    createExistingWorktreeWorkerTerminal({
      runtime: r.runtime,
      worktreeId: r.home,
      agent: 'codex',
      taskId: 'task-unknown',
      effects: [],
      person: 'no-one'
    })
  ).rejects.toMatchObject({ code: 'worker_starter_unknown' })
})
