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
import { createSessionTabsTabDeltaDecoder } from '../../../shared/remote-runtime/session-graph/session-tabs-tab-delta'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { All, C, rig, settleTeammateRig, Tabs, TEAMMATE } from './teammate-tabs.test-support'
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

it('publishes a new teammate’s first frame with their Home in it, selected, and no terminal', async () => {
  const r = await rig({ firstOpen: true })
  const ownersHome = () => r.runtime['store']?.getBots?.()[0]?.chatSessionId ?? null
  const owner = await r.ownerView()
  const ownersHomeBefore = ownersHome()

  const frames = await r.subscribe('mate-desk')

  expectHomeSelected(frames[0]!, r.homeOf())
  expect(terminalsOf(r)).toBe(0)
  expect(r.mineSaved()).toEqual([r.homeOf()])
  await chatTabCommandsSettled()
  // The owner's own Home and lists are byte for byte as they were.
  expect(ownersHome()).toBe(ownersHomeBefore)
  expect(await r.ownerView()).toBe(owner)
})

it('answers a teammate’s first list read with their Home', async () => {
  const r = await rig({ firstOpen: true })
  expectHomeSelected(await r.list('mate-desk'), r.homeOf())
})

it('answers a teammate’s first census read with their Home', async () => {
  const r = await rig({ firstOpen: true })
  // A windowless host (orca serve) answers the all-workspace census from main's own graph.
  r.runtime['restoreHeadlessGraphAuthority']()
  const census = All.parse(await r.call('mate-desk', 'session.tabs.listAll', null))
  expectHomeSelected(
    census.snapshots.find((frame) => frame.worktree === r.workspace)!,
    r.homeOf()
  )
})

it('streams a teammate’s first census frame with their Home', async () => {
  const r = await rig({ firstOpen: true })
  // A windowless host (orca serve) answers the all-workspace census from main's own graph.
  r.runtime['restoreHeadlessGraphAuthority']()
  const frames = await r.subscribe('mate-desk', true)
  expectHomeSelected(
    frames.find((frame) => frame.worktree === r.workspace)!,
    r.homeOf()
  )
})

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

it('brings the same Home back after a restart, with no second one opened', async () => {
  const r = await rig({ firstOpen: true })
  await r.list('mate-desk')
  const home = r.homeOf()

  const fresh = await rig({ opened: await physicalReload(r) })
  const frames = await fresh.subscribe('mate-desk')

  expect(fresh.homeOf()).toBe(home)
  expectHomeSelected(frames[0]!, home)
})

it('gives a teammate shared again after removal their Home in their list once more', async () => {
  const r = await rig({ firstOpen: true })
  await r.list('mate-desk')
  const share = r.runtime['store']
    ?.getBots?.()
    .find((entry) => entry.id === TEAMMATE.botId)
    ?.shares?.find((entry) => entry.kind === 'account' && entry.accountId === TEAMMATE.accountId)
  await r.call('owner-desk', 'bots.teamShares.remove', {
    botId: TEAMMATE.botId,
    shareId: share!.shareId
  })
  await chatTabCommandsSettled()
  expect(r.runtime['mobileSessionTabsByWorktree'].get(r.listOf())).toBeUndefined()

  const bot = r.runtime['store']!.getBots!().find((entry) => entry.id === TEAMMATE.botId)!
  r.profile.saveBot({
    ...bot,
    shares: [...(bot.shares ?? []), { ...share!, shareId: 'share-again' }]
  })

  expectHomeSelected((await r.subscribe('mate-desk'))[0]!, r.homeOf())
})

it('opens the Home on the next tab call after the first open failed', async () => {
  const r = await rig({ firstOpen: true })
  const ownerBefore = await r.ownerView()
  vi.spyOn(r.runtime, 'ensureStructuredAgentSessionHost').mockRejectedValueOnce(
    new Error('chat host down')
  )

  const failed = await r.list('mate-desk')
  expect(failed.tabs).toEqual([])
  expect(hostSnapshotAffirmsWorktreeContents(failed)).toBe(false)
  expect(r.homeOf()).toBeNull()

  expectHomeSelected(await r.list('mate-desk'), r.homeOf())
  expect(await r.ownerView()).toBe(ownerBefore)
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

it('delivers Home on a subscribed stream after a timed-out first open without affirming empty', async () => {
  const r = await rig({ firstOpen: true })
  const ownerBefore = await r.ownerView()
  const install = r.runtime.ensureStructuredAgentSessionHost.bind(r.runtime)
  let unstick = (): void => {}
  const stuck = new Promise<void>((resolve) => (unstick = resolve))
  vi.spyOn(r.runtime, 'ensureStructuredAgentSessionHost').mockImplementationOnce(async () => {
    await stuck
    return install()
  })
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const rawReplies = r.stream('mate-desk', 'session.tabs.subscribe', {
      worktree: `id:${r.workspace}`
    })
    await vi.advanceTimersByTimeAsync(TEAMMATE_HOME_FIRST_WAIT_MS)
    vi.useRealTimers()

    const tabDelta = createSessionTabsTabDeltaDecoder()
    const frames: Tabs[] = []
    let decodedCount = 0
    const decodeNewFrames = () => {
      while (decodedCount < rawReplies.length) {
        const reply = rawReplies[decodedCount++]
        const decoded =
          typeof reply === 'object' &&
          reply !== null &&
          'ok' in reply &&
          reply.ok === true &&
          'result' in reply
            ? tabDelta.decode(reply.result)
            : null
        if (decoded?.ok) {
          frames.push(Tabs.parse(decoded.result))
        }
      }
      return frames
    }

    await vi.waitFor(() => expect(decodeNewFrames().length).toBeGreaterThan(0), { timeout: 10_000 })
    expect(frames[0]!.tabs).toEqual([])
    expect(hostSnapshotAffirmsWorktreeContents(frames[0]!)).toBe(false)

    unstick()
    await teammateHomeFirstSettled(r.runtime)
    await vi.waitFor(() => expect(decodeNewFrames().length).toBeGreaterThan(1), { timeout: 10_000 })
    expect(hostSnapshotAffirmsWorktreeContents(frames.at(-1)!)).toBe(true)
    expectHomeSelected(frames.at(-1)!, r.homeOf())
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
