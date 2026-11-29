// A teammate's own list in their agent's Home is never published empty: their Home is in it, selected,
// on every first read, so their computer's empty-workspace terminal seeder never fires. Through the
// real dispatcher, runtime, chat host and record store.
import { afterEach, expect, it, vi } from 'vitest'
import { TEAMMATE_HOME_FIRST_WAIT_MS } from './teammate-home-first'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { All, C, rig, settleTeammateRig, TEAMMATE, type Tabs } from './teammate-tabs.test-support'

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
  vi.spyOn(r.runtime, 'ensureStructuredAgentSessionHost').mockRejectedValueOnce(
    new Error('chat host down')
  )

  expect((await r.list('mate-desk')).tabs).toEqual([])
  expect(r.homeOf()).toBeNull()

  expectHomeSelected(await r.list('mate-desk'), r.homeOf())
})

it('answers a tab call whose first open is stuck, and opens the Home on the next call', async () => {
  const r = await rig({ firstOpen: true })
  const install = r.runtime.ensureStructuredAgentSessionHost.bind(r.runtime)
  let unstick = (): void => {}
  const stuck = new Promise<void>((resolve) => (unstick = resolve))
  vi.spyOn(r.runtime, 'ensureStructuredAgentSessionHost').mockImplementationOnce(async () => {
    await stuck
    return install()
  })
  // Real time still runs, so the rig's own timers fire; the wait is jumped past.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const answered = r.list('mate-desk')
    await vi.advanceTimersByTimeAsync(TEAMMATE_HOME_FIRST_WAIT_MS)
    expect((await answered).tabs).toEqual([])
  } finally {
    vi.useRealTimers()
  }

  unstick()
  expectHomeSelected(await r.list('mate-desk'), r.homeOf())
})
