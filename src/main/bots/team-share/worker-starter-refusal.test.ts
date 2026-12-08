// A terminal worker opens as its starter's tab, so one whose starter shares no agent here has nowhere
// to open and is refused; its chat worker runs with no tab. The owner's work always names him, so his
// never reaches the refusal, whatever the window is doing or wherever his call came from.
import { afterEach, expect, it } from 'vitest'
import { startingDispatchCreator } from '../../runtime/rpc/methods/orchestration/runs/dispatch-creator'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { toAppSshPtyId } from '../../../shared/remote-runtime/ssh/ssh-pty-id'
import { workerTabPerson } from './chat-tab-person'
import {
  hostChatsOf,
  sessionCreator,
  stampedDispatch,
  startTerminalWorker,
  startWorker
} from './home-worker-start.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { O, OTHER, rig, SCOPE, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { showBotSessionTab } from '../bot-session-tab-show'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ORCHESTRATION_RESET_METHODS } from '../../runtime/rpc/methods/orchestration/runs/reset-methods'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { insertStartingDispatchContextRow } from '../../runtime/orchestration/db/dispatch-row-writer'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'

afterEach(settleTeammateRig)

it('never refuses the owner’s terminal worker: every way his work starts names him', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  const closed = await openTerminal(r, 'owner-desk')
  await r.runtime.onPtyExit(closed.ptyId, 0)
  r.runtime['terminalIdentity'].bindPty(toAppSshPtyId('legacy-ssh', 'relay-pty'), 'term_legacy')
  const loop = r.runtime.getOrchestrationDb().createCoordinatorRun({
    spec: 'loop',
    coordinatorHandle: 'coordinator',
    starter: startingDispatchCreator(r.runtime, undefined, undefined, undefined).starter
  })
  const terminal = (handle: string): DispatchCreator => ({ kind: 'terminal', handle })
  const starts: DispatchCreator[] = [
    { kind: 'system' },
    { kind: 'system', ...(loop.starter_person ? { starter: loop.starter_person } : {}) },
    sessionCreator(O),
    terminal(owners.terminal),
    terminal(closed.terminal),
    terminal('orchestrator'),
    terminal('term_legacy'),
    terminal('term_unregistered')
  ]
  for (const creator of starts) {
    const worker = await startTerminalWorker(r, creator, r.home)
    expect(r.runtime.isOwnerPtyId(worker.ptyId!)).toBe(true)
  }
  // With his window's graph reloading, each start still names him.
  r.runtime['beginGraphReload'](r.runtime['authoritativeWindowId'] ?? 1)
  for (const creator of starts) {
    expect(workerTabPerson(r.runtime.bots.list(), stampedDispatch(r, creator), r.home)).toBe(
      'owner'
    )
  }
})

it('starts no one’s work from a removed teammate’s chat in a Home still shared with another', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const theirs = await r.create('mate-desk', `id:${r.home}`)
  await r.runtime.bots.update(TEAMMATE.botId, (saved) => ({
    shares: saved.shares?.filter(
      (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
    )
  }))
  const creator = sessionCreator(theirs)

  expect(stampedDispatch(r, creator).starter_person).toBe(`account:${TEAMMATE.accountId}`)
  const worker = await startWorker(r, creator, r.home)
  expect(await hostChatsOf(r, r.home)).not.toContain(worker.sessionId)
  expect(r.host.isSessionTabVisible(worker.sessionId)).toBe(false)
  await expect(startTerminalWorker(r, creator, r.home)).rejects.toMatchObject({
    code: 'worker_starter_unknown'
  })
  // Their chat itself is no one's tab in the Home: the agent showing it opens none of the owner's.
  expect(r.runtime.chatTabPersonOf(theirs)).toBe('no-one')
  await showBotSessionTab(r.runtime, r.runtime.bots.list()[0]!, theirs)
  expect(await hostChatsOf(r, r.home)).not.toContain(theirs)
})

/** `orca orchestration reset --all`, through its method. */
async function resetAll(r: Awaited<ReturnType<typeof rig>>) {
  const reset = await new RpcDispatcher({
    runtime: r.runtime,
    methods: ORCHESTRATION_RESET_METHODS
  }).dispatch({
    id: 'reset',
    authToken: '',
    method: 'orchestration.reset',
    params: { all: true },
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
  })
  expect(reset, JSON.stringify(reset)).toMatchObject({ ok: true })
}

/** A kept-open worker chat starting more work from the owner's runtime. */
const fromWorkerChat = (worker: {
  handle: string
  paneKey: string
  sessionId: string
}): DispatchCreator => {
  if (!isOrcaSessionId(worker.sessionId)) {
    throw new Error('a worker chat is named by its Orca session id')
  }
  return {
    kind: 'terminal',
    handle: worker.handle,
    paneKey: worker.paneKey,
    orcaSessionId: worker.sessionId
  }
}

it('keeps the owner’s kept-open worker chat his after orchestration.reset', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const keptOpen = await startWorker(r, { kind: 'system' }, r.home)
  await resetAll(r)
  // The reset ends the worker's record with its Dispatch; the chat stays open.
  expect(
    resolveStructuredWorkerIdentityForSession(keptOpen.sessionId, r.runtime.getOrchestrationDb())
  ).toBeNull()

  const terminal = await startTerminalWorker(r, fromWorkerChat(keptOpen), r.home)
  expect(r.runtime.isOwnerPtyId(terminal.ptyId!)).toBe(true)
  const chat = await startWorker(r, fromWorkerChat(keptOpen), r.home)
  expect(await hostChatsOf(r, r.home)).toContain(chat.sessionId)
})

it('keeps a teammate’s kept-open worker chat theirs after orchestration.reset: its work lands in their own workspace', async () => {
  const r = await rig({ home: 'other' })
  const keptOpen = await startWorker(r, sessionCreator(await r.create('mate-desk')), r.home, SCOPE)
  await resetAll(r)

  const worker = await startWorker(r, fromWorkerChat(keptOpen), r.home)
  expect(r.mine().chats).toEqual([keptOpen.sessionId, worker.sessionId])
  expect(await hostChatsOf(r, r.home)).not.toContain(worker.sessionId)
})

it('reads a worker chat whose Run is gone by its own stamp: the owner’s stays his', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const keptOpen = await startWorker(r, { kind: 'system' }, r.home)
  // Its Run's rows go while its record stays (only the rows a reset removes).
  r.runtime.getOrchestrationDb().db.prepare('DELETE FROM dispatch_contexts').run()

  expect(r.runtime.chatTabPersonOf(keptOpen.sessionId)).toBe('owner')
  const terminal = await startTerminalWorker(r, fromWorkerChat(keptOpen), r.home)
  expect(r.runtime.isOwnerPtyId(terminal.ptyId!)).toBe(true)
})

it('stamps the owner’s retry of a removed teammate’s Dispatch his own; a teammate’s retry continues theirs', async () => {
  const r = await rig({ home: 'other' })
  const db = r.runtime.getOrchestrationDb()
  const prior = stampedDispatch(r, { kind: 'system', starter: `account:${TEAMMATE.accountId}` })
  db.db.prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?").run(prior.id)
  const retry = (id: string, creatorStarter: string) => {
    insertStartingDispatchContextRow(db.db, {
      id,
      runId: prior.run_id,
      taskId: prior.task_id,
      contractVersion: ORCHESTRATION_CONTRACT_VERSION,
      launchTokenHash: null,
      depth: 1,
      retryOfDispatchId: prior.id,
      creatorStarter,
      knowledge: {
        knowledgeAudience: null,
        knowledgeMemoryFlush: null,
        knowledgeFederatedOrigin: null
      },
      priorFailures: 1
    })
    db.db.prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?").run(id)
    return db.getDispatchContextById(id)
  }

  const owners = retry('ctx_retry_owner', 'owner')
  expect(owners?.starter_person).toBe('owner')
  expect(workerTabPerson(r.runtime.bots.list(), owners, r.home)).toBe('owner')
  expect(retry('ctx_retry_other', `account:${OTHER.accountId}`)?.starter_person).toBe(
    `account:${TEAMMATE.accountId}`
  )
})
