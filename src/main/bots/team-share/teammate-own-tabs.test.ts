// Each person on a shared agent's host has their own tab list in its Home; every other workspace has
// one list, shared. Through the real dispatcher, runtime, chat host and record store.
import { afterEach, expect, it } from 'vitest'
import {
  physicalReload,
  savedIds
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { B, C, O, OTHER, rig, sessions, settleTeammateRig } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

it('leaves the owner’s Home list byte-identical through a teammate’s reveal, create, close and a restore', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const before = await r.ownerView()
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
  const owner = await probe.ownerState()

  await r.reveal('mate-desk', C)
  const created = await r.create('mate-desk')
  await r.reveal('mate-desk', B)
  await r.closeMine(B)
  await chatTabCommandsSettled()

  // The held-mail set is host-wide; a newly attached window (the probe's) is sent it whole.
  const relays = probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')
  const ownerAfter = await probe.ownerState()
  probe.close()
  expect(relays).toEqual([])
  expect(ownerAfter).toBe(owner)
  expect(await r.ownerView()).toBe(before)
  expect(r.mine().chats).toEqual([C, created])
  expect(r.mineSaved()).toEqual([C, created])
  expect(r.host.isSessionTabVisible(created)).toBe(false)

  // A restart: the owner's list comes back as it was, and so does Mate's own.
  const fresh = await rig({ opened: await physicalReload(r) })
  expect(await fresh.hostChats()).toEqual([O])
  expect(savedIds(fresh)).toEqual([O])
  expect(sessions(await fresh.list('owner-desk'))).toEqual([O])
  expect(fresh.mine().chats).toEqual([C, created])
})

it('refuses a teammate’s lifecycle close naming another teammate’s own workspace', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const others = await openTerminal(r, 'other-desk')
  await chatTabCommandsSettled()
  const otherK = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...OTHER
  })
  const before = JSON.stringify(await r.list('other-desk'))

  const close = await r.send('mate-desk', 'session.tabs.closeLifecycle', {
    worktree: `id:${otherK}`,
    tabId: others.id,
    reason: 'cleanup',
    publicationEpoch: (await r.list('other-desk')).publicationEpoch,
    terminal: others.terminal
  })
  await chatTabCommandsSettled()

  expect(close).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(JSON.stringify(await r.list('other-desk'))).toBe(before)
})

it('never returns to a closed tab when it opens again, after a restart too (#50219 round 1, 4; round 2, 2)', async () => {
  const r = await rig()
  await r.reveal('mate-desk', B)
  await r.reveal('mate-desk', C)
  await r.closeMine(C)
  expect(r.mine().chats).toEqual([B])
  expect(r.mineSaved()).toEqual([B])

  const fresh = await rig({ opened: await physicalReload(r) })
  expect(fresh.mine().chats).toEqual([B])
  await fresh.reveal('mate-desk', C)
  expect(fresh.mine().chats).toEqual([B, C])
})

it('restores the owner’s Home on a cold start a teammate’s first call begins, beside their own list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)

  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
  // The teammate's list is the first call after the restart: it starts the host's restore.
  await fresh.list('mate-desk')
  expect(fresh.mine().chats).toEqual([C])
  expect(await fresh.hostChats()).toEqual([O])
  expect(sessions(await fresh.list('owner-desk'))).toEqual([O])
})
