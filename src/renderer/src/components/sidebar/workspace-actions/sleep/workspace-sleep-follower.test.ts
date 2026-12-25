import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  clearWorktreeSleepIntent,
  hasWorktreeSleepIntent
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { wasLastSleptByUser } from '@/lib/workspace/sleep/workspace-sleep-cause'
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

  it('leaves tabs untouched on an ended notice when every tab already has a live PTY', async () => {
    const liveTab = makeTab('tab-live', 'pty-live', 0)

    useAppStore.setState({
      activeWorktreeId: WT,
      tabsByWorktree: { [WT]: [liveTab] },
      ptyIdsByTabId: { [liveTab.id]: ['pty-live'] }
    })
    const tabsBefore = useAppStore.getState().tabsByWorktree

    await followWorkspaceSleep(
      { worktreeId: WT, phase: 'ended', slept: true, stoppedPtyIds: null, records: null },
      { keepBrowserTabs: true }
    )

    expect(useAppStore.getState().tabsByWorktree).toBe(tabsBefore)
    expect(useAppStore.getState().tabsByWorktree[WT]?.[0]?.generation).toBe(0)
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

describe('followWorkspaceSleep notes who slept a workspace', () => {
  it("tells the user's Sleep from a project move's pause", () => {
    followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
    expect(wasLastSleptByUser(WT)).toBe(true)
    followWorkspaceSleep({ worktreeId: WT, phase: 'started', projectMovePauseId: 'pause-1' })
    expect(wasLastSleptByUser(WT)).toBe(false)
  })
})
