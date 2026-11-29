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
import { O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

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
})
