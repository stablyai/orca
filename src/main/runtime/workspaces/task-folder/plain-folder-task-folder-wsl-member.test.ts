import type * as FsPromises from 'node:fs/promises'
import type * as TaskFolderGit from './task-folder-git'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'

const { mkdir, addTaskFolderGitMember, runTaskFolderGit } = vi.hoisted(() => ({
  mkdir: vi.fn(),
  addTaskFolderGitMember: vi.fn(),
  runTaskFolderGit: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, default: { ...actual, mkdir }, mkdir }
})
vi.mock('./task-folder-git', async (importOriginal) => ({
  ...(await importOriginal<typeof TaskFolderGit>()),
  addTaskFolderGitMember,
  runTaskFolderGit
}))

import { maybeMaterializePlainFolderTaskFolder } from './plain-folder-task-folder-plan'
import { TaskFolderWslMemberOnWindowsDriveError } from './task-folder-wsl-member-placement'

const originalPlatform = process.platform
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it.each(['C:\\Users\\me\\orca\\workspaces', '\\\\?\\C:\\Users\\me\\orca\\workspaces'])(
  'refuses a WSL Git member under the Windows-drive task root %s before creating anything',
  async (workspaceDir) => {
    const folder: Repo = {
      id: 'folder',
      path: 'C:\\work\\site',
      displayName: 'site',
      badgeColor: '#000',
      addedAt: 0,
      kind: 'folder'
    }
    const store = {
      getRepo: () => undefined,
      getRepos: () => [folder],
      getProjectHostSetups: () => [
        {
          id: 's',
          projectId: 'p',
          hostId: 'local',
          repoId: 'folder',
          path: folder.path,
          displayName: 'site'
        }
      ],
      getProjects: () => [
        {
          id: 'p',
          members: [
            {
              id: 'api',
              displayName: 'api',
              kind: 'git' as const,
              sourcePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\api',
              sourceHostId: 'local'
            }
          ]
        }
      ]
    }

    await expect(
      maybeMaterializePlainFolderTaskFolder({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the planner reads only these four store methods
        store: store as unknown as Parameters<
          typeof maybeMaterializePlainFolderTaskFolder
        >[0]['store'],
        repo: folder,
        settings: { nestWorkspaces: false, workspaceDir },
        requestedName: 'feat',
        fallbackId: 'abc'
      })
    ).rejects.toThrow(TaskFolderWslMemberOnWindowsDriveError)
    expect(mkdir).not.toHaveBeenCalled()
    expect(addTaskFolderGitMember).not.toHaveBeenCalled()
    expect(runTaskFolderGit).not.toHaveBeenCalled()
  }
)
