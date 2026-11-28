// One teammate act, watched from the owner's side of a shared agent's Home.
import { expect, vi } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import type { rig } from './teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

const HOST_WIDE = new Set(['sleepingMailChanged', 'botsChanged'])

/** One teammate act, watched: the owner gets nothing and sees nothing new, and no chat stops. */
export async function ownerUntouchedBy(
  r: Rig,
  act: () => Promise<unknown>,
  {
    ends = false,
    dispatches = false,
    home = r.workspace
  }: {
    /** The act ends a chat by design (a delete, a Home Chat replaced). */
    ends?: boolean
    /** The act starts workers: their Dispatches tell every window the starting chat's workers
     *  changed, as orchestration does for any chat; no tab moves with it. */
    dispatches?: boolean
    /** The Home watched, when it is not the rig's workspace. */
    home?: string
  } = {}
): Promise<void> {
  const view = await r.ownerView()
  const probe = ownerWindowProbe(r.runtime, r.profile, home)
  const ignored = dispatches
    ? new Set([...HOST_WIDE, 'orchestrationSessionWorkersChanged'])
    : HOST_WIDE
  const stops = vi.spyOn(r.host, 'close')
  try {
    const owner = await probe.ownerState()
    await act()
    await chatTabCommandsSettled()
    // The held-mail set is host-wide, so a newly attached window (the probe's) is sent it whole,
    // and the agents list is too (a share's Home Chat pointer).
    expect(probe.relays.filter((relay) => !ignored.has(relay.name))).toEqual([])
    expect(await probe.ownerState()).toBe(owner)
    if (!ends) {
      expect(stops).not.toHaveBeenCalled()
    }
  } finally {
    probe.close()
    stops.mockRestore()
  }
  expect(await r.ownerView()).toBe(view)
}
