import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { readFilterHiddenProjectRevealWorkspace } from './filter-hidden-project-reveal'

const initialState = useAppStore.getState()

describe('readFilterHiddenProjectRevealWorkspace', () => {
  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  // Choosing a row the Projects section never lists changes the filters and still shows no project.
  it('picks the hidden default checkout over workspaces the Projects section never lists', () => {
    const repo = {
      id: 'beta',
      path: '/repos/beta',
      displayName: 'beta',
      badgeColor: '#000000',
      addedAt: 0
    }
    const botListed = makeWorktree('beta::/tmp/bot', 'bot', { repoId: 'beta' })
    const unregisteredRuntime = makeWorktree('beta::/tmp/runtime', 'runtime', {
      repoId: 'beta',
      hostId: toRuntimeExecutionHostId('unregistered')
    })
    const beingRemoved = makeWorktree('beta::/tmp/removed', 'removed', {
      repoId: 'beta',
      removing: true,
      removalRecorded: true
    })
    const defaultCheckout = makeWorktree('beta::/repos/beta', 'main', {
      repoId: 'beta',
      isMainWorktree: true
    })
    const worktrees = [botListed, unregisteredRuntime, beingRemoved, defaultCheckout]
    useAppStore.setState({
      repos: [repo],
      worktreesByRepo: { beta: worktrees },
      hideDefaultBranchWorkspace: true
    })

    expect(
      readFilterHiddenProjectRevealWorkspace('repo:beta', {
        repoMap: new Map([['beta', repo]]),
        projectGrouping: { projects: [], projectHostSetups: [] },
        visibleWorktrees: [],
        worktrees,
        botListedWorktreeIdentities: new Set([getWorktreeHostIdentity(botListed)])
      })
    ).toBe(defaultCheckout)
  })
})
