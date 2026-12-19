import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { getFolderWorkspacePathStatus } from './folder-workspace-path-status'

it('checks the selected local repo without inferring from a matching SSH path', async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-local-path-status-')))
  try {
    const path = join(sandbox, 'absent')
    const local: Repo = { id: 'local-repo', path, displayName: 'local', addedAt: 1, badgeColor: '' }
    const ssh: Repo = { ...local, id: 'ssh-repo', connectionId: 'ssh-connection' }
    const store = { getRepos: () => [local, ssh] }
    await expect(getFolderWorkspacePathStatus(store, { scope: 'path', path })).resolves.toEqual({
      path,
      exists: false,
      reason: 'ambiguous-connection'
    })
    await expect(
      getFolderWorkspacePathStatus(store, { scope: 'path', path, localRepoId: local.id })
    ).resolves.toEqual({ path, exists: false, reason: 'missing' })
    await expect(
      getFolderWorkspacePathStatus(store, { scope: 'path', path, localRepoId: ssh.id })
    ).resolves.toEqual({ path, exists: false, reason: 'unavailable' })
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})
