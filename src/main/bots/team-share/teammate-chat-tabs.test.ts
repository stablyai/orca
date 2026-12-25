// A teammate's chat tabs live in their own workspace in a shared agent's Home: each open, close and
// rename there leaves the owner's window, chat tabs and the chat's host tab row as they were, and a

import { afterEach, expect, it, vi } from 'vitest'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { B, C, O, rig, settleTeammateRig } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

it('restores a teammate’s chats into their own list after a restart, never into the owner’s', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)

  const fresh = await rig({ opened: await physicalReload(r) })

  expect(fresh.mine().chats).toEqual([C, B])
  expect(await fresh.hostChats()).toEqual([O])
  expect([B, C].filter((id) => fresh.host.isSessionTabVisible(id))).toEqual([])
})

it('closes a deleted chat in a teammate’s list, the owner’s list left as it was', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)

  await ownerUntouchedBy(
    r,
    async () => {
      expect(await r.call('mate-desk', 'agentSession.delete', { sessionId: C })).toMatchObject({
        outcome: 'deleted'
      })
    },
    { ends: true }
  )

  expect(r.mine().chats).toEqual([B])
  expect(r.mineSaved()).toEqual([B])
})

it('keeps a chat closed when its save lands after the restore, as under a main-owned layout', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
  // Saves land later, in order, as main's layout queue applies them.
  const save = fresh.runtime['changeWindowlessChatTabs'].bind(fresh.runtime)
  const held: (() => Promise<void>)[] = []
  fresh.runtime['changeWindowlessChatTabs'] = (...args) =>
    new Promise<void>((resolve) => held.push(() => save(...args).then(resolve)))

  const closing = fresh.call('mate-desk', 'agentSession.close', { sessionId: C })
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await fresh.runtime.restoreStructuredAgentSessionTabs()
  expect(fresh.mine().chats).toEqual([B])
  for (const land of held.splice(0)) {
    await land()
  }
  await closing

  expect(fresh.mine().chats).toEqual([B])
  expect(fresh.mineSaved()).toEqual([B])
})
