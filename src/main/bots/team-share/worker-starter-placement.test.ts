// Whose a worker in a shared agent's Home is, stamped once as its Run starts from facts nothing can
// race: the owner's own work keeps today's tab in his list, a teammate's lands in their own
// workspace. Never read later from what is still around, nor from a window's graph.
import { afterEach, expect, it } from 'vitest'
import { startingDispatchCreator } from '../../runtime/rpc/methods/orchestration/runs/dispatch-creator'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import {
  hostChatsOf,
  sessionCreator,
  startTerminalWorker,
  startWorker
} from './home-worker-start.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { O, rig, SCOPE, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { toAppSshPtyId } from '../../../shared/remote-runtime/ssh/ssh-pty-id'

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

/** The owner's window reloading its graph, as a renderer restart begins one: its handles cleared,
 *  live terminal reads refused until it settles. */
const reloadWindow = (r: Rig) =>
  r.runtime['beginGraphReload'](r.runtime['authoritativeWindowId'] ?? 1)

it('keeps the owner’s workers in his list when nothing names a teammate: a reloading window, a label, legacy SSH, an unregistered or closed terminal', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  const closed = await openTerminal(r, 'owner-desk')
  await r.runtime.onPtyExit(closed.ptyId, 0)
  r.runtime['terminalIdentity'].bindPty(toAppSshPtyId('legacy-ssh', 'relay-pty'), 'term_legacy')
  reloadWindow(r)
  const handles = [
    owners.terminal,
    'orchestrator',
    'term_legacy',
    'term_unregistered',
    closed.terminal
  ]
  const workers: string[] = []
  for (const handle of handles) {
    workers.push((await startWorker(r, { kind: 'terminal', handle }, r.home)).sessionId)
  }

  expect(await hostChatsOf(r, r.home)).toEqual(workers)
  expect(r.mine().chats).toEqual([])
})

it('names a teammate’s own terminal by its id while the owner’s window reloads', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const mates = await openTerminal(r, 'mate-desk', r.home)
  reloadWindow(r)
  const worker = await startWorker(r, { kind: 'terminal', handle: mates.terminal }, r.home)

  expect(r.mine().chats).toEqual([worker.sessionId])
  expect(await hostChatsOf(r, r.home)).toEqual([])
})

it('lands the workers a teammate’s kept-open worker chat starts in their own workspace', async () => {
  const r = await rig({ home: 'other' })
  const keptOpen = await startWorker(r, sessionCreator(await r.create('mate-desk')), r.home, SCOPE)
  if (!isOrcaSessionId(keptOpen.sessionId)) {
    throw new Error('a worker chat is named by its Orca session id')
  }
  // Its own Run is done; the chat stays open and starts more work from the owner's runtime.
  r.runtime
    .getOrchestrationDb()
    .db.prepare("UPDATE dispatch_contexts SET status = 'completed'")
    .run()
  const worker = await startWorker(
    r,
    {
      kind: 'terminal',
      handle: keptOpen.handle,
      paneKey: keptOpen.paneKey,
      orcaSessionId: keptOpen.sessionId
    },
    r.home
  )

  expect(r.mine().chats).toEqual([keptOpen.sessionId, worker.sessionId])
})

it('lands the work a teammate’s kept-open terminal worker outside the Home starts in their own workspace', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  // Their worker in a workspace that is no agent's Home runs in its one list, under no person key.
  const theirs = await startTerminalWorker(
    r,
    sessionCreator(await r.create('mate-desk')),
    r.workspace,
    SCOPE
  )
  expect(r.runtime.isTeammatePtyId(theirs.ptyId!)).toBe(false)
  // Its own Run is done; the terminal stays open and starts more work from the owner's runtime.
  r.runtime
    .getOrchestrationDb()
    .db.prepare("UPDATE dispatch_contexts SET status = 'completed'")
    .run()
  const creator: DispatchCreator = {
    kind: 'terminal',
    handle: theirs.handle,
    paneKey: theirs.paneKey ?? undefined
  }
  const worker = await startWorker(r, creator, r.home)

  expect(r.mine().chats).toEqual([worker.sessionId])
  // A coordinator loop it starts (`orchestration.run`) is stamped theirs too.
  expect(startingDispatchCreator(r.runtime, theirs.handle, undefined, undefined).starter).toBe(
    `account:${TEAMMATE.accountId}`
  )
})
