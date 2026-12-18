// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'
import { useAppStore } from '@/store'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { useTaskPageRepoSelection } from './use-task-page-repo-selection'
import { useTaskPageStoreBindings } from './use-task-page-store-bindings'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeRepo(id: string, canonicalKey: string): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#6366f1',
    addedAt: 100,
    gitRemoteIdentity: {
      canonicalKey,
      remoteName: 'origin',
      remoteUrl: `https://${canonicalKey}.git`
    }
  }
}

function makeGitHubWorkItem(repoId: string): GitHubWorkItem {
  return {
    id: `gh-${repoId}-1`,
    type: 'issue',
    number: 1,
    title: 'Issue 1',
    state: 'open',
    url: `https://github.com/org/${repoId}/issues/1`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: 'octocat',
    repoId
  }
}

function makeGitLabWorkItem(repoId: string): GitLabWorkItem {
  return {
    id: `gl-${repoId}-1`,
    type: 'issue',
    number: 1,
    title: 'GitLab Issue 1',
    state: 'opened',
    url: `https://gitlab.com/org/${repoId}/-/issues/1`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: 'tanuki',
    repoId
  }
}

describe('useTaskPageRepoSelection', () => {
  it('selects only preselectedRepoId on initial mount without overwriting defaultRepoSelection', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))

    expect([...result.current.repoSelection]).toEqual(['repo-b'])
    expect(useAppStore.getState().settings?.defaultRepoSelection).toEqual(['repo-a', 'repo-b'])
  })

  it('live-syncs to a new preselectedRepoId when an explicit shortcut pageData updates after mount', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: true },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      useAppStore.setState({
        taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
      })
    })

    expect([...result.current.repoSelection]).toEqual(['repo-b'])
    expect(useAppStore.getState().settings?.defaultRepoSelection).toEqual(['repo-a', 'repo-b'])
  })

  it('resets back to single preselectedRepoId when receiving a fresh explicit shortcut pageData after manual multi-select', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a', 'repo-b']))
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      useAppStore.setState({
        taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: true }
      })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-a'])
  })

  it('does not overwrite manual setRepoSelection updates when pageData reference stays unchanged', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-b']))
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a', 'repo-b']))
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('preserves multi-repo selection across GitHub/GitLab detail navigation and Back history replay', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: {}
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      useAppStore.setState({
        taskPageData: {
          taskSource: 'github',
          preselectedRepoId: 'repo-a',
          openGitHubWorkItem: makeGitHubWorkItem('repo-a')
        }
      })
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      useAppStore.setState({
        taskPageData: {
          taskSource: 'gitlab',
          preselectedRepoId: 'repo-a',
          openGitLabWorkItem: makeGitLabWorkItem('repo-a')
        }
      })
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      applyWorktreeNavViewEntry('tasks')
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('does not re-narrow selection on Back replay after an earlier shortcut preselection and manual multi-select', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a', 'repo-b']))
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      applyWorktreeNavViewEntry('tasks')
    })
    expect(useAppStore.getState().taskPageData.replaceRepoSelection).toBeUndefined()
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('retains pending shortcut preselection when mounting before repos load and applies it once eligible', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result, rerender } = renderHook(() =>
      useTaskPageRepoSelection(useTaskPageStoreBindings())
    )
    expect([...result.current.repoSelection]).toEqual([])

    act(() => {
      useAppStore.setState({ repos: [repoA, repoB] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    rerender()
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a', 'repo-b']))
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('retains pending shortcut preselection when fresh pageData arrives before the target repo is in repos', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA],
      taskPageData: {}
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      useAppStore.setState({
        taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
      })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      useAppStore.setState({ repos: [repoA, repoB] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a']))
    })
    expect([...result.current.repoSelection]).toEqual(['repo-a'])
  })

  it('clears a pending shortcut preselection when the user manually changes selection before the repo arrives', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    const repoC = makeRepo('repo-c', 'github.com/org/repo-c')
    useAppStore.setState({
      repos: [repoA, repoC],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-c'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-c']))
    })
    expect([...result.current.repoSelection]).toEqual(['repo-c'])

    act(() => {
      useAppStore.setState({ repos: [repoA, repoB, repoC] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-c'])
  })

  it('preserves saved defaultRepoSelection on history-restored remount when replaceRepoSelection is cleared', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a', replaceRepoSelection: undefined },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))

    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
    expect([...result.current.resolvedInitialSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('preserves saved defaultRepoSelection on detail-navigation mount without replaceRepoSelection', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: {
        taskSource: 'github',
        preselectedRepoId: 'repo-a',
        openGitHubWorkItem: makeGitHubWorkItem('repo-a')
      },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))

    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
    expect([...result.current.resolvedInitialSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('keeps explicit pending shortcut selection scoped when the target arrives alone before other repos', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual([])

    act(() => {
      useAppStore.setState({ repos: [repoB] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      useAppStore.setState({ repos: [repoB, repoA] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])
  })

  it('keeps explicit singleton shortcut selection scoped on mount when another repo arrives later', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoB],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      useAppStore.setState({ repos: [repoB, repoA] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])
  })

  it('restores sticky-all expansion after a manual setRepoSelection on a singleton repo', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoB],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-b']))
    })
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      useAppStore.setState({ repos: [repoB, repoA] })
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('falls back to sticky-all expansion when an explicit shortcut target repo is removed from the catalog', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    const repoC = makeRepo('repo-c', 'github.com/org/repo-c')
    useAppStore.setState({
      repos: [repoB],
      taskPageData: { preselectedRepoId: 'repo-b', replaceRepoSelection: true }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-b'])

    act(() => {
      useAppStore.setState({ repos: [repoA] })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      useAppStore.setState({ repos: [repoA, repoC] })
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-c'])
  })

  it('warms GitHub SWR cache for saved defaultRepoSelection unless replaceRepoSelection is true', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    const prefetchWorkItems = vi.fn()
    useAppStore.setState({
      repos: [repoA, repoB],
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a']
      },
      prefetchWorkItems
    })

    useAppStore.getState().openTaskPage({
      taskSource: 'github',
      preselectedRepoId: 'repo-b',
      openGitHubWorkItem: makeGitHubWorkItem('repo-b')
    })

    expect(prefetchWorkItems.mock.calls.map((call) => call[0])).toEqual(['repo-a'])

    prefetchWorkItems.mockClear()

    useAppStore.getState().openTaskPage({
      taskSource: 'github',
      preselectedRepoId: 'repo-b',
      replaceRepoSelection: true
    })

    expect(prefetchWorkItems.mock.calls.map((call) => call[0])).toEqual(['repo-b'])
  })
})
