import { afterEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../../store/types'
import { setPureClientPartitionFrozen } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { isFrozenPureClientOnlyFieldChange } from './pure-client-frozen-field-skip'

const FROZEN_ENV = 'env-frozen-collision'
const FROZEN_HOST = toRuntimeExecutionHostId(FROZEN_ENV)
const OTHER_HOST = toRuntimeExecutionHostId('env-other-unfrozen')

function makeRepo(id: string, executionHostId: ExecutionHostId): AppState['repos'][number] {
  return {
    id,
    path: `/work/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0,
    executionHostId
  }
}

function makeState(repos: AppState['repos']): AppState {
  const partial: Partial<AppState> = {
    repos,
    folderWorkspaces: [],
    projectGroups: [],
    restoredRuntimeHostIdByWorkspaceSessionKey: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AppState field read by isFrozenPureClientOnlyFieldChange
  return partial as AppState
}

function checkActiveGroupChange(repos: AppState['repos'], worktreeId: string): boolean {
  const emptyRecord = {}
  return isFrozenPureClientOnlyFieldChange({
    field: 'activeGroupIdByWorktree',
    prevFields: { activeGroupIdByWorktree: { [worktreeId]: 'g-1' } },
    nextFields: { activeGroupIdByWorktree: { [worktreeId]: 'g-2' } },
    prevTabsSource: emptyRecord,
    tabsSource: emptyRecord,
    prevUnifiedTabsSource: emptyRecord,
    unifiedTabsSource: emptyRecord,
    state: makeState(repos)
  })
}

describe('isFrozenPureClientOnlyFieldChange', () => {
  afterEach(() => {
    setPureClientPartitionFrozen(FROZEN_ENV, false)
  })

  it('skips saves for a repo owned exclusively by a frozen pure-client runtime host', () => {
    setPureClientPartitionFrozen(FROZEN_ENV, true)
    const repos = [makeRepo('repo-remote', FROZEN_HOST)]
    expect(checkActiveGroupChange(repos, 'repo-remote::/srv/ws-1')).toBe(true)
  })

  it('does not treat a colliding repo ID shared across local and a frozen runtime host as frozen', () => {
    setPureClientPartitionFrozen(FROZEN_ENV, true)
    const localFirst = [
      makeRepo('repo-shared', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-shared', FROZEN_HOST)
    ]
    const runtimeFirst = [
      makeRepo('repo-shared', FROZEN_HOST),
      makeRepo('repo-shared', LOCAL_EXECUTION_HOST_ID)
    ]
    expect(checkActiveGroupChange(localFirst, 'repo-shared::/local/ws-1')).toBe(false)
    expect(checkActiveGroupChange(runtimeFirst, 'repo-shared::/local/ws-1')).toBe(false)
  })

  it('does not treat a repo ID shared across two runtime hosts as unambiguously frozen', () => {
    setPureClientPartitionFrozen(FROZEN_ENV, true)
    const repos = [
      makeRepo('repo-dual-runtime', OTHER_HOST),
      makeRepo('repo-dual-runtime', FROZEN_HOST)
    ]
    expect(checkActiveGroupChange(repos, 'repo-dual-runtime::/other/ws-1')).toBe(false)
  })
})
