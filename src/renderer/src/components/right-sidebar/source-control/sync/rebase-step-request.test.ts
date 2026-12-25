// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import * as rebaseClient from '@/runtime/source-control/git/runtime-git-rebase-client'
import { useAppStore } from '@/store'
import {
  captureOperationStatusOwner,
  getWorktreeOperationStore,
  type RebaseStopReading
} from '../panel/worktree-operation-store'
import { inspectRebaseStop } from './rebase-step-request'

const initial = useAppStore.getState()
const empty: RebaseStopReading = {
  token: { head: 'a', step: '1', incarnation: 'run' },
  branch: 'feature',
  blocked: 'empty',
  indexObservation: 'old'
}

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

it.each(['unchanged', 'unread', 'ended', 'moved', 'superseded', 'new reading'])(
  'only pins a failed refresh to the unchanged rebase (%s)',
  async (outcome) => {
    vi.spyOn(rebaseClient, 'continueRuntimeGitRebase').mockResolvedValue({
      outcome: 'not_rebasing'
    })
    const store = createStore(() => getWorktreeOperationStore(null, null, undefined).getState())
    const stop = outcome === 'unread' ? null : empty
    store.setState({ rebaseStop: stop })
    useAppStore.setState({
      gitConflictOperationByWorktree: { w: 'rebase' },
      gitStatusHeadByWorktree: { w: 'a' }
    })
    let current = true
    const pending: [RebaseStopReading | null, boolean][] = []
    await inspectRebaseStop(
      { target: { kind: 'local' }, worktreeId: 'w', worktreePath: '/repo' },
      store,
      'a',
      stop ? 'new' : null,
      stop,
      () => current,
      async (shouldApply) => {
        const reading = store.getState().rebaseStop
        await Promise.resolve()
        if (outcome === 'ended') {
          useAppStore.setState({ gitConflictOperationByWorktree: { w: 'unknown' } })
        } else if (outcome === 'moved') {
          useAppStore.setState({ gitStatusHeadByWorktree: { w: 'b' } })
        } else if (outcome === 'superseded') {
          current = false
        } else if (outcome === 'new reading') {
          store.setState({ rebaseStop: { ...empty, blocked: null } })
        }
        pending.push([reading, shouldApply()])
      }
    )
    expect(pending).toEqual([[stop, outcome !== 'superseded']])
    expect(store.getState().rebaseStopInspectFailure).toEqual(
      outcome === 'unchanged' || outcome === 'unread' ? { head: 'a', message: null } : null
    )
  }
)

it('rejects late inspection replies across placement, person, host and store changes', () => {
  const scope = {
    worktreeId: 'child',
    repoId: 'repo',
    executionHostId: 'local',
    placementWorkspaceId: 'folder:home',
    presentation: 'card',
    connectionId: null,
    runtimeOwnerEnvironmentId: undefined
  } as const
  const store = getWorktreeOperationStore('child', 'local', 'first')
  useAppStore.setState({
    activeWorkspaceKey: 'person:home:bot:alex',
    activeWorkspaceExecutionHostId: 'local'
  })
  const alex = captureOperationStatusOwner(store, 'child', scope)
  expect(alex()).toBe(true)
  useAppStore.setState({ activeWorkspaceKey: 'person:home:bot:sam' })
  expect(alex()).toBe(false)
  const sam = captureOperationStatusOwner(store, 'child', scope)
  expect(sam()).toBe(true)
  useAppStore.setState({ activeWorkspaceExecutionHostId: 'ssh:other' })
  expect(sam()).toBe(false)
  useAppStore.setState({ activeWorkspaceKey: 'folder:other' })
  expect(captureOperationStatusOwner(store, 'child', scope)()).toBe(false)
  useAppStore.setState({ activeWorkspaceKey: 'folder:home' })
  const home = captureOperationStatusOwner(store, 'child', scope)
  expect(home()).toBe(true)
  getWorktreeOperationStore('child', 'local', 'replacement')
  expect(home()).toBe(false)
})
