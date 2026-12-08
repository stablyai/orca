import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'

const warning = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { warning } }))

import { warnIfProjectCrossesWslFilesystemBoundary } from './project-wsl-filesystem-boundary-advisory'

const repo: Repo = {
  id: 'r',
  path: 'C:\\code\\app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 0
}
const settings = { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' } } as const

function project(preference?: Project['localWindowsRuntimePreference']): Project {
  return {
    id: 'p',
    displayName: 'app',
    badgeColor: '',
    sourceRepoIds: ['r'],
    createdAt: 0,
    updatedAt: 0,
    ...(preference ? { localWindowsRuntimePreference: preference } : {})
  }
}

describe('WSL filesystem boundary advisory on add', () => {
  beforeEach(() => warning.mockClear())

  it('stays quiet for a new drive project main pinned to Git for Windows', async () => {
    await warnIfProjectCrossesWslFilesystemBoundary(
      repo,
      async () => [project({ kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' })],
      settings
    )
    expect(warning).not.toHaveBeenCalled()
  })

  it('warns when the drive project’s Git runs in WSL', async () => {
    await warnIfProjectCrossesWslFilesystemBoundary(repo, async () => [project()], settings)
    expect(warning).toHaveBeenCalledOnce()
  })
})
