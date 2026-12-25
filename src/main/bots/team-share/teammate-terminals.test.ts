// A teammate's own terminals in a shared agent's Home: their workspace-wide acts take their own list,
// and nothing their terminals do (bells, finished agents, sizes) reaches the owner. Through the real
// dispatcher, runtime and record store; the host's PTY daemon is the only stand-in.
import { afterEach, expect, it } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { rig, settleTeammateRig } from './teammate-tabs.test-support'
import { bothTerminals, openTerminal, type Rig } from './teammate-terminals.test-support'

afterEach(settleTeammateRig)

const live = (r: Rig, ptyId: string) => r.runtime['ptysById'].get(ptyId)?.connected === true

it('stops or closes all of a Home’s terminals in the caller’s own list alone', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const worktree = `id:${r.workspace}`
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  try {
    const before = await probe.ownerState()
    // Sleeping the whole workspace stays the owner's.
    expect(await r.send('mate-desk', 'worktree.sleep', { worktree })).toMatchObject({ ok: false })
    await r.call('mate-desk', 'terminal.stop', { worktree })
    await chatTabCommandsSettled()
    expect(live(r, mates.ptyId)).toBe(false)
    expect(live(r, owners.ptyId)).toBe(true)
    expect(await probe.ownerState()).toBe(before)

    const again = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    expect(await r.call('mate-desk', 'terminal.closeAll', { worktree })).toMatchObject({
      closed: 1,
      stopped: 1
    })
    await chatTabCommandsSettled()
    expect(live(r, again.ptyId)).toBe(false)
    expect(live(r, owners.ptyId)).toBe(true)
    expect((await r.list('mate-desk')).tabs).toEqual([])
    expect(await probe.ownerState()).toBe(before)
  } finally {
    probe.close()
  }

  // The owner's closes the host's list alone, as before.
  const matesLast = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  await r.call('owner-desk', 'terminal.closeAll', { worktree })
  expect(live(r, owners.ptyId)).toBe(false)
  expect(live(r, matesLast.ptyId)).toBe(true)
})
