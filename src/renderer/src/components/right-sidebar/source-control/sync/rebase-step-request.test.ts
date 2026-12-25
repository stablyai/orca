// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import * as rebaseClient from '@/runtime/source-control/git/runtime-git-rebase-client'
import { useAppStore } from '@/store'
import {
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
    const pending: (RebaseStopReading | null)[] = []
    await inspectRebaseStop(
      { target: { kind: 'local' }, worktreeId: 'w', worktreePath: '/repo' },
      store,
      'a',
      stop ? 'new' : null,
      stop,
      () => current,
      async () => {
        pending.push(store.getState().rebaseStop)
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
      }
    )
    expect(pending).toEqual([stop])
    expect(store.getState().rebaseStopInspectFailure).toEqual(
      outcome === 'unchanged' || outcome === 'unread' ? { head: 'a', message: null } : null
    )
  }
)
