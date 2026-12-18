// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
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

describe('useTaskPageRepoSelection', () => {
  it('selects only preselectedRepoId on initial mount without overwriting defaultRepoSelection', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-b' },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))

    expect([...result.current.repoSelection]).toEqual(['repo-b'])
    expect(useAppStore.getState().settings?.defaultRepoSelection).toEqual(['repo-a', 'repo-b'])
  })

  it('live-syncs to a new preselectedRepoId when pageData updates after mount', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a' },
      settings: {
        ...useAppStore.getInitialState().settings,
        defaultRepoSelection: ['repo-a', 'repo-b']
      }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      useAppStore.setState({ taskPageData: { preselectedRepoId: 'repo-b' } })
    })

    expect([...result.current.repoSelection]).toEqual(['repo-b'])
    expect(useAppStore.getState().settings?.defaultRepoSelection).toEqual(['repo-a', 'repo-b'])
  })

  it('resets back to single preselectedRepoId when receiving a fresh pageData object after manual multi-select', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a' }
    })

    const { result } = renderHook(() => useTaskPageRepoSelection(useTaskPageStoreBindings()))
    expect([...result.current.repoSelection]).toEqual(['repo-a'])

    act(() => {
      result.current.setRepoSelection(new Set(['repo-a', 'repo-b']))
    })
    expect([...result.current.repoSelection].sort()).toEqual(['repo-a', 'repo-b'])

    act(() => {
      useAppStore.setState({ taskPageData: { preselectedRepoId: 'repo-a' } })
    })
    expect([...result.current.repoSelection]).toEqual(['repo-a'])
  })

  it('does not overwrite manual setRepoSelection updates when pageData reference stays unchanged', () => {
    const repoA = makeRepo('repo-a', 'github.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'github.com/org/repo-b')
    useAppStore.setState({
      repos: [repoA, repoB],
      taskPageData: { preselectedRepoId: 'repo-a' }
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
})
