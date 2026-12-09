import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { resolveActiveChartWorkspace } from './chart-rpc-client'

function makeState(
  activeWorktreeId: string | null
): Pick<AppState, 'activeWorktreeId' | 'repos' | 'worktreesByRepo' | 'folderWorkspaces'> {
  const repo = {
    id: 'repo_1',
    displayName: 'Orca',
    path: '/tmp/orca',
    badgeColor: '#000000',
    addedAt: 0,
    connectionId: null
  }
  const worktree = {
    id: 'wt_1',
    repoId: 'repo_1',
    path: '/tmp/orca/wt1',
    displayName: 'wt1'
  }
  const folder = {
    id: 'folder_1',
    name: 'Standalone Docs',
    folderPath: '/tmp/docs'
  }
  return {
    activeWorktreeId,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only repo/worktree/folder fields read by workspace resolution.
    repos: [repo] as unknown as AppState['repos'],
    worktreesByRepo: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only worktree fields read by workspace resolution.
      repo_1: [worktree] as unknown as AppState['worktreesByRepo']['repo_1']
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only folder fields read by workspace resolution.
    folderWorkspaces: [folder] as unknown as AppState['folderWorkspaces']
  }
}

describe('resolveActiveChartWorkspace', () => {
  it('CR-47: decodes folder:<id> keys and refuses falling back to unrelated worktrees when selection is unresolved', () => {
    expect(resolveActiveChartWorkspace(makeState('folder:folder_1'))).toMatchObject({
      workspaceId: 'folder_1',
      label: 'Standalone Docs',
      isGitRepo: false,
      target: { kind: 'local' }
    })

    expect(resolveActiveChartWorkspace(makeState('worktree:wt_1'))).toMatchObject({
      workspaceId: 'wt_1',
      isGitRepo: true
    })

    expect(resolveActiveChartWorkspace(makeState('folder:missing_folder'))).toBeNull()
    expect(resolveActiveChartWorkspace(makeState('missing_wt'))).toBeNull()
    expect(resolveActiveChartWorkspace(makeState(null))).toMatchObject({ workspaceId: 'wt_1' })
  })
})
