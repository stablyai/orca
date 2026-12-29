import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  clearWorktreeSleepIntent,
  hasWorktreeSleepIntent,
  isPaneSleepingInView
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { followWorkspaceSleep } from './workspace-sleep-follower'

const WT = 'repo-1::/work/wt-sleep'

function makeTab(id: string, ptyId: string | null, sortOrder: number): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId: WT,
    title: 'zsh',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1,
    generation: 0
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearWorktreeSleepIntent(WT)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('followWorkspaceSleep reopen during sleep', () => {
  it('remounts slept tabs without remounting a tab that has a live PTY', async () => {
    const sleptTab = makeTab('tab-slept', 'pty-slept', 0)
    const liveTab = makeTab('tab-live', 'pty-live', 1)

    useAppStore.setState({
      activeWorktreeId: WT,
      tabsByWorktree: { [WT]: [sleptTab] },
      ptyIdsByTabId: { [sleptTab.id]: ['pty-slept'] }
    })

    followWorkspaceSleep({ worktreeId: WT, phase: 'started' }, { keepBrowserTabs: true })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()

    // User reopens the workspace and opens a live tab before the sleep commits.
    useAppStore.setState((current) => ({
      activeWorktreeId: WT,
      tabsByWorktree: { ...current.tabsByWorktree, [WT]: [sleptTab, liveTab] },
      ptyIdsByTabId: { ...current.ptyIdsByTabId, [liveTab.id]: ['pty-live'] }
    }))

    await followWorkspaceSleep(
      { worktreeId: WT, phase: 'ended', slept: true, stoppedPtyIds: null, records: null },
      { keepBrowserTabs: true }
    )

    const tabs = useAppStore.getState().tabsByWorktree[WT] ?? []
    expect(tabs.find((tab) => tab.id === sleptTab.id)?.generation).toBe(1)
    expect(tabs.find((tab) => tab.id === liveTab.id)?.generation).toBe(0)
    expect(tabs.find((tab) => tab.id === liveTab.id)?.pendingActivationSpawn).toBeUndefined()
  })
})

it('keeps a tab window on its slept workspace, with only the terminals it stopped remounted', async () => {
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
  const sleptTab = makeTab('tab-slept', 'pty-slept', 0)
  const endedTab = makeTab('tab-ended', null, 1)
  useAppStore.setState({
    activeWorktreeId: WT,
    tabsByWorktree: { [WT]: [sleptTab, endedTab] },
    ptyIdsByTabId: { [sleptTab.id]: ['pty-slept'], [endedTab.id]: [] }
  })

  followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
  expect(useAppStore.getState().activeWorktreeId).toBe(WT)
  await followWorkspaceSleep({
    worktreeId: WT,
    phase: 'ended',
    slept: true,
    stoppedPtyIds: null,
    records: null
  })

  const generations = useAppStore.getState().tabsByWorktree[WT]?.map((tab) => tab.generation)
  expect(generations).toEqual([1, 0])
})

it('revives in a tab window only the terminals a failed sleep did stop', async () => {
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
  const stoppedTab = makeTab('tab-stopped', 'pty-stopped', 0)
  const keptTab = makeTab('tab-kept', 'pty-kept', 1)
  useAppStore.setState({
    activeWorktreeId: WT,
    tabsByWorktree: { [WT]: [stoppedTab, keptTab] },
    ptyIdsByTabId: { [stoppedTab.id]: ['pty-stopped'], [keptTab.id]: ['pty-kept'] }
  })

  followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
  await followWorkspaceSleep({
    worktreeId: WT,
    phase: 'ended',
    slept: false,
    stoppedPtyIds: ['pty-stopped'],
    records: null
  })

  const generations = useAppStore.getState().tabsByWorktree[WT]?.map((tab) => tab.generation)
  expect(generations).toEqual([1, 0])
  expect(hasWorktreeSleepIntent(WT)).toBe(false)
})

it("keeps the open workspace selected when a finished worker's release puts it to sleep", async () => {
  useAppStore.setState({ activeWorktreeId: WT })

  followWorkspaceSleep({ worktreeId: WT, phase: 'started', keepShown: true })
  expect(useAppStore.getState().activeWorktreeId).toBe(WT)
  await followWorkspaceSleep({
    worktreeId: WT,
    phase: 'ended',
    keepShown: true,
    slept: true,
    stoppedPtyIds: [],
    records: []
  })

  expect(useAppStore.getState().activeWorktreeId).toBe(WT)
  expect(hasWorktreeSleepIntent(WT)).toBe(false)
})

describe("a person's Sleep that overlaps a finished worker's release", () => {
  const release = { worktreeId: WT, keepShown: true } as const
  const releaseEnded = (slept: boolean) =>
    followWorkspaceSleep({
      ...release,
      phase: 'ended',
      slept,
      stoppedPtyIds: [],
      records: []
    })
  const sleepEnded = (slept = true) =>
    followWorkspaceSleep({
      worktreeId: WT,
      phase: 'ended',
      slept,
      stoppedPtyIds: [],
      records: []
    })

  it.each([
    { starts: 'release first', ends: 'release first' },
    { starts: 'release first', ends: 'Sleep first' },
    { starts: 'Sleep first', ends: 'release first' },
    { starts: 'Sleep first', ends: 'Sleep first' }
  ])('leaves the workspace asleep: starts $starts, ends $ends', async ({ starts, ends }) => {
    useAppStore.setState({ activeWorktreeId: WT })
    const releaseStarted = () => followWorkspaceSleep({ ...release, phase: 'started' })
    const sleepStarted = () => followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    if (starts === 'release first') {
      releaseStarted()
      sleepStarted()
    } else {
      sleepStarted()
      releaseStarted()
    }
    for (const end of ends === 'release first'
      ? [() => releaseEnded(false), () => sleepEnded()]
      : [() => sleepEnded(), () => releaseEnded(false)]) {
      await end()
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
    }
    expect(hasWorktreeSleepIntent(WT)).toBe(true)
  })

  function openLateTerminal(): string {
    const tab = makeTab('tab-late', 'pty-late', 0)
    const leafId = '11111111-1111-4111-8111-111111111111'
    useAppStore.setState({
      activeWorktreeId: WT,
      tabsByWorktree: { [WT]: [tab] },
      ptyIdsByTabId: { [tab.id]: ['pty-late'] },
      terminalLayoutsByTabId: {
        [tab.id]: { root: { type: 'leaf', leafId }, activeLeafId: leafId, expandedLeafId: null }
      }
    })
    return makePaneKey(tab.id, leafId)
  }

  it('leaves no pane marked asleep by the replaced release', async () => {
    const paneKey = openLateTerminal()

    followWorkspaceSleep({ ...release, phase: 'started' })
    expect(isPaneSleepingInView(paneKey)).toBe(true)
    followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    await releaseEnded(true)
    await sleepEnded()

    expect(isPaneSleepingInView(paneKey)).toBe(false)
  })

  it('leaves no pane marked asleep in a tab window when both sleeps fail', async () => {
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
    const paneKey = openLateTerminal()

    followWorkspaceSleep({ ...release, phase: 'started' })
    followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    expect(isPaneSleepingInView(paneKey)).toBe(true)
    await releaseEnded(false)
    await sleepEnded(false)

    expect(isPaneSleepingInView(paneKey)).toBe(false)
  })

  it('keeps a stopped pane marked asleep over a second Sleep in a tab window', () => {
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
    const paneKey = openLateTerminal()
    followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    useAppStore.setState({ ptyIdsByTabId: { 'tab-late': [] } })
    followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    expect(isPaneSleepingInView(paneKey)).toBe(true)
  })
})
