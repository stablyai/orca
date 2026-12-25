// A teammate's own list in their agent's Home is never published empty: their Home is in it, selected,
// on every first read, so their computer's empty-workspace terminal seeder never fires. Through the
// real dispatcher, runtime, chat host and record store.
import { afterEach, expect, it, vi } from 'vitest'
import { TEAMMATE_HOME_FIRST_WAIT_MS, teammateHomeFirstSettled } from './teammate-home-first'
import { hostSnapshotAffirmsWorktreeContents } from '../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX,
  UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import type { Tabs } from './teammate-tabs.test-support'
import { C, rig, settleTeammateRig } from './teammate-tabs.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

/** The frame is the Home alone, selected. A teammate's computer seeds a terminal only into a frame
 *  with no tabs (`shouldBootstrapInitialWebRuntimeTerminal`), so this one never seeds. */
function expectHomeSelected(frame: Tabs, home: string | null): void {
  expect(home).not.toBeNull()
  expect(frame.tabs.map((tab) => tab.sessionId ?? tab.id)).toEqual([home])
  expect(frame.activeTabId).toBe(frame.tabs[0]?.id)
}

const terminalsOf = (r: Rig) =>
  [...r.runtime['ptysById'].keys()].length +
  (r.runtime['mobileSessionTabsByWorktree'].get(r.listOf())?.tabs ?? []).filter(
    (tab) => tab.type === 'terminal'
  ).length

it('opens one Home for a teammate’s devices reading at once', async () => {
  const r = await rig({ firstOpen: true })
  const [desk, phone] = await Promise.all([
    r.list('mate-desk'),
    r.list('mate-phone', undefined, undefined, 'mobile')
  ])

  expectHomeSelected(desk, r.homeOf())
  expect(phone.tabs.map((tab) => tab.sessionId)).toEqual([r.homeOf()])
  expect(r.mine().chats).toEqual([r.homeOf()])
})

it('keeps the list of a teammate who already had tabs as it was: nothing added, nothing selected', async () => {
  const r = await rig({ firstOpen: true })
  await r.reveal('mate-desk', C)
  const before = r.mine()

  await r.list('mate-desk')

  expect(r.mine()).toEqual(before)
  expect(r.homeOf()).toBeNull()
})

it('joins the in-flight open on retry after timeout and withholds authority until Home lands', async () => {
  const r = await rig({ firstOpen: true })
  const ownerBefore = await r.ownerView()
  const install = r.runtime.ensureStructuredAgentSessionHost.bind(r.runtime)
  let unstick = (): void => {}
  const stuck = new Promise<void>((resolve) => (unstick = resolve))
  const assertEnabled = vi.spyOn(r.runtime.bots, 'assertEnabled')
  vi.spyOn(r.runtime, 'ensureStructuredAgentSessionHost').mockImplementationOnce(async () => {
    await stuck
    return install()
  })
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = r.list('mate-desk')
    await vi.advanceTimersByTimeAsync(TEAMMATE_HOME_FIRST_WAIT_MS)
    vi.useRealTimers()

    const timedOut = await first
    expect(timedOut.tabs).toEqual([])
    expect(timedOut.publicationEpoch).toBe(
      `${UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`
    )
    expect(hostSnapshotAffirmsWorktreeContents(timedOut)).toBe(false)

    // The settle path stays pending while the timed-out open is still running.
    let settled = false
    const settling = teammateHomeFirstSettled(r.runtime).then(() => {
      settled = true
    })

    // Retry while the first open is still in-flight: must join it, never start a second open.
    const retry = r.list('mate-desk')
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(assertEnabled).toHaveBeenCalledTimes(1)

    unstick()
    expectHomeSelected(await retry, r.homeOf())
    await settling
    expect(settled).toBe(true)
    expect(assertEnabled).toHaveBeenCalledTimes(1)
    expect(terminalsOf(r)).toBe(0)
    await chatTabCommandsSettled()
    expect(await r.ownerView()).toBe(ownerBefore)
  } finally {
    vi.useRealTimers()
    unstick()
    await teammateHomeFirstSettled(r.runtime)
  }
})

it('loads an older saved empty teammate list as authoritative empty without opening Home', async () => {
  const r = await rig({ firstOpen: true })
  const ownerBefore = await r.ownerView()
  const saved = r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
  r.profile.setWorkspaceSession(
    {
      ...saved,
      unifiedTabs: { ...saved?.unifiedTabs, [r.listOf()]: [] }
    },
    TEAMMATE_HOMES_SESSION_PARTITION
  )

  const frame = await r.list('mate-desk')
  expect(frame.tabs).toEqual([])
  expect(hostSnapshotAffirmsWorktreeContents(frame)).toBe(true)
  expect(r.homeOf()).toBeNull()
  expect(await r.ownerView()).toBe(ownerBefore)
})
