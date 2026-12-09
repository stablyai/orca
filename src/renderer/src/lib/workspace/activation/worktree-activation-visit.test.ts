import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { getWorktreeVisitTimestamp } from './worktree-visit-recency'
import { buildActivationStateTransition, visitStampsFor } from './worktree-activation-visit'

afterEach(() => {
  vi.useRealTimers()
})

it('stamps the workspace being left when asked, so leaving counts as a visit', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  const previous = { worktreeId: 'a', hostId: null }

  expect(visitStampsFor('b', previous, undefined, false)).toEqual([['b']])
  expect(visitStampsFor('b', previous, undefined, true)).toEqual([
    ['a', 999_999, undefined],
    ['b', 1_000_000]
  ])
})

it('counts leaving a worktree as a visit while "Hide inactive" is on', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  const state = {
    activeWorktreeId: 'a',
    activeWorkspaceExecutionHostId: null,
    markWorktreeVisited: vi.fn(),
    activeRepoId: 'r1',
    isNavigatingHistory: true,
    hideInactiveWorkspaces: true
  }
  const visitFields = {
    ...state,
    lastVisitedAtByWorktreeId: {},
    getKnownWorktreeById: () => undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a same-repo visit without history reads only these fields.
  const current = visitFields as unknown as AppState

  const transition = buildActivationStateTransition(state, 'b', {
    repoId: 'r1',
    stampsVisit: true,
    nextHostId: null
  })
  const visits = transition?.stateTransition(current).patch.lastVisitedAtByWorktreeId

  expect(getWorktreeVisitTimestamp(visits, { id: 'a' })).toBe(999_999)
  expect(getWorktreeVisitTimestamp(visits, { id: 'b' })).toBe(1_000_000)
})
