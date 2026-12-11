import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '@/store/index'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  clearWorktreeSleepIntent,
  hasWorktreeSleepIntent
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { followWorkspaceSleep } from './workspace-sleep-follower'

vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

const WT = 'repo-1::/work/wt-dormant-audit'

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
  clearWorktreeSleepIntent(WT)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('switch-off parity: workspace-sleep-follower', () => {
  it('ended sleep on a reopened workspace does not bump generation of a connecting or exited tab', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)

    const sleptTab = makeTab('tab-slept', 'pty-slept', 0)
    const connectingNewTab = makeTab('tab-new-connecting', null, 1)

    useAppStore.setState({
      activeWorktreeId: WT,
      tabsByWorktree: { [WT]: [sleptTab] },
      ptyIdsByTabId: { [sleptTab.id]: ['pty-slept'] }
    })

    followWorkspaceSleep({ worktreeId: WT, phase: 'started' }, { keepBrowserTabs: true })

    useAppStore.setState((current) => ({
      activeWorktreeId: WT,
      tabsByWorktree: { ...current.tabsByWorktree, [WT]: [sleptTab, connectingNewTab] },
      ptyIdsByTabId: { ...current.ptyIdsByTabId, [connectingNewTab.id]: [] }
    }))

    let sleepIntentDuringGenerationBump: boolean | null = null
    const unsubscribe = useAppStore.subscribe((next, prev) => {
      const prevGen =
        prev.tabsByWorktree[WT]?.find((t) => t.id === connectingNewTab.id)?.generation ?? 0
      const nextGen =
        next.tabsByWorktree[WT]?.find((t) => t.id === connectingNewTab.id)?.generation ?? 0
      if (nextGen !== prevGen) {
        sleepIntentDuringGenerationBump = hasWorktreeSleepIntent(WT)
      }
    })

    try {
      await followWorkspaceSleep(
        { worktreeId: WT, phase: 'ended', slept: true, stoppedPtyIds: null, records: null },
        { keepBrowserTabs: true }
      )
    } finally {
      unsubscribe()
    }

    const tabs = useAppStore.getState().tabsByWorktree[WT] ?? []
    const newTab = tabs.find((tab) => tab.id === connectingNewTab.id)
    expect(newTab?.generation).toBe(0)
    expect(newTab?.pendingActivationSpawn).toBeUndefined()
    expect(sleepIntentDuringGenerationBump).toBeNull()
  })
})
