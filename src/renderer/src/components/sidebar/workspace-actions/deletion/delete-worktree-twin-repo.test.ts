import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'

const git: Repo = { id: 'app', path: '/src/app', displayName: 'app', badgeColor: '', addedAt: 0 }
const folder: Repo = { ...git, kind: 'folder', executionHostId: 'runtime:box' }

describe('folder verdict for a workspace whose repo id is on two hosts', () => {
  it('follows the workspace’s own host, so a git checkout keeps its change checks', () => {
    const repos = [git, folder]
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app', hostId: 'local' })).toBe(false)
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app' })).toBe(false)
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app', hostId: 'runtime:box' })).toBe(true)
    // A lone row needs no host stamp.
    expect(isFolderWorkspaceDelete([folder], { repoId: 'app' })).toBe(true)
  })
})
