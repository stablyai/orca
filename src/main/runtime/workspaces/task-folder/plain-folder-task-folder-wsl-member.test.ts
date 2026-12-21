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
import {
  assertTaskFolderGitMembersShareRootFilesystem,
  TaskFolderMemberFilesystemMismatchError
} from './task-folder-wsl-member-placement'

const originalPlatform = process.platform
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

const UBUNTU_API = '\\\\wsl.localhost\\Ubuntu\\home\\me\\api'
const UBUNTU_WORKSPACES = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces'

it.each([
  [UBUNTU_API, 'C:\\Users\\me\\orca\\workspaces'],
  [UBUNTU_API, '\\\\?\\C:\\Users\\me\\orca\\workspaces'],
  ['C:\\src\\api', UBUNTU_WORKSPACES],
  ['\\\\wsl.localhost\\Kali\\home\\me\\api', UBUNTU_WORKSPACES]
])(
  'refuses the Git member %s under the task root %s before creating anything',
  async (sourcePath, workspaceDir) => {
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
              sourcePath,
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
    ).rejects.toThrow(TaskFolderMemberFilesystemMismatchError)
    expect(mkdir).not.toHaveBeenCalled()
    expect(addTaskFolderGitMember).not.toHaveBeenCalled()
    expect(runTaskFolderGit).not.toHaveBeenCalled()
  }
)

it.each([
  [UBUNTU_WORKSPACES, UBUNTU_API],
  ['C:\\Users\\me\\orca\\workspaces', 'C:\\src\\api']
])(
  "classifies a WSL-runtime drive anchor by its Git's distro, allowing the task root %s",
  (root, companionPath) => {
    const member = (name: string, sourcePath: string) => ({
      memberId: name,
      displayName: name,
      kind: 'git' as const,
      sourcePath,
      segment: name
    })
    const plan = {
      anchor: member('app', 'C:\\src\\app'),
      companions: [member('api', companionPath)]
    }
    expect(() =>
      assertTaskFolderGitMembersShareRootFilesystem(plan, () => root, 'Ubuntu')
    ).not.toThrow()
  }
)
