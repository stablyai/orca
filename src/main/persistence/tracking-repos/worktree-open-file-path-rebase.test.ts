import { expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { rebaseWorkspaceSessionPathsForWorktree } from './worktree-identity-path-rebase'

it('keeps runtime files in place and moves frontmatter overrides exactly once', () => {
  const from = 'repo::/base/old'
  const to = 'repo::/base'
  const localSource = '/base/old/old/a.md'
  const localDestination = '/base/old/a.md'
  const remoteId = ownedEditorFileId(localSource, from, 'runtime-a')
  const newRemoteId = ownedEditorFileId(localSource, to, 'runtime-a')
  const oldLocalId = ownedEditorFileId(localSource, from, null)
  const newLocalId = ownedEditorFileId(localDestination, to, null)
  const state: WorkspaceSessionState = {
    activeRepoId: 'repo',
    activeWorktreeId: to,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFilesByWorktree: {
      [to]: [
        [localSource, 'runtime-a', 'remote draft'],
        [localSource, null, 'local draft'],
        [localDestination, null, 'local neighbor']
      ].map(([filePath, runtimeEnvironmentId, dirtyDraftContent]) => ({
        filePath: filePath ?? '',
        relativePath: 'a.md',
        language: 'markdown',
        worktreeId: to,
        runtimeEnvironmentId,
        dirtyDraftContent: dirtyDraftContent ?? undefined
      }))
    },
    activeFileIdByWorktree: { [to]: remoteId },
    markdownFrontmatterVisible: { [localSource]: true, [oldLocalId]: false, [remoteId]: true }
  }

  const migrated = rebaseWorkspaceSessionPathsForWorktree(state, to, '/base/old', '/base', from)

  expect(
    migrated?.openFilesByWorktree?.[to]?.map(({ filePath, dirtyDraftContent }) => [
      filePath,
      dirtyDraftContent
    ])
  ).toEqual([
    ['/base/old/old/a.md', 'remote draft'],
    ['/base/old/a.md', 'local draft'],
    ['/base/a.md', 'local neighbor']
  ])
  expect(migrated?.activeFileIdByWorktree?.[to]).toBe(newRemoteId)
  expect(migrated?.markdownFrontmatterVisible).toEqual({
    '/base/old/a.md': true,
    [newLocalId]: false,
    [newRemoteId]: true
  })
})
