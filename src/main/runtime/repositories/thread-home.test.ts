import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_REQUEST } from '#shared/folder-workspaces/thread-home'
import { isStandaloneTerminalWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { createProjectGroup } from '#shared/project/groups/project-groups'
import type { Repo } from '#shared/repository/repo-types'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import { removeEmptyThreadFolder } from './thread-home'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../../bots/core/profile-state-root', async (original) => ({
  ...(await original<object>()),
  profileStateRoot: () => state.root
}))

let folder: string

beforeEach(async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'orca-thread-home-')))
  state.root = join(temp, 'profile')
  folder = join(temp, 'user-folder')
  await mkdir(state.root)
  await mkdir(folder)
})

afterEach(() => rm(join(state.root, '..'), { recursive: true, force: true }))

function setup(repos: Partial<Repo>[] = []) {
  const groups: ProjectGroup[] = []
  const folders: FolderWorkspace[] = []
  const store = {
    getProjectGroups: () => groups,
    getFolderWorkspaces: () => folders,
    getRepos: () => repos,
    getSettings: () => ({ agentCmdOverrides: {}, disabledTuiAgents: [] }),
    createProjectGroup: (input: Parameters<typeof createProjectGroup>[0]) => {
      groups.push(createProjectGroup(input))
      return groups.at(-1)
    },
    createFolderWorkspace: ({ workspaceId, ...input }: { workspaceId: string }) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation and removal read only these fields.
      folders.push({ id: workspaceId, ...input } as unknown as FolderWorkspace)
      return folders.at(-1)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create reads only the store and the notice.
  const deps = { getStore: () => store, notifyReposChanged: vi.fn() } as never
  const controller = new RuntimeProjectGroupController(deps)
  const create = async (input: { folderPath?: string; name?: string }) =>
    (
      await controller.createFolderWorkspace({
        projectGroupId: THREAD_HOME_REQUEST,
        agentLaunchMode: 'structured',
        ...input
      })
    ).folderWorkspace
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal reads only the rows above.
  return { create, folders, store: store as never }
}

it('never deletes a folder the user chose, even an empty one', async () => {
  const { create, folders, store } = setup()
  const chosen = await create({ folderPath: folder, name: 'Terminal' })
  const own = await create({})
  expect(own.folderPath).toBe(join(state.root, 'threads', own.id))
  expect(chosen.folderPath).toBe(folder)

  folders.length = 0
  await removeEmptyThreadFolder(store, chosen)
  await removeEmptyThreadFolder(store, own)

  expect(existsSync(folder)).toBe(true)
  expect(existsSync(own.folderPath)).toBe(false)
})

it('opens the home folder on this host whatever SSH projects share its path', async () => {
  const { create } = setup([{ path: join(homedir(), 'app'), connectionId: 'devbox' }])
  const { folderPath } = await create({ folderPath: '~', name: 'Terminal' })
  expect(folderPath).toBe(homedir())
  expect(await readdir(state.root)).toEqual([])
})

it('never offers to remove the folder older threads share, but does one that only ends like it', async () => {
  const { create } = setup()
  const chosen = join(folder, 'threads', 'home')
  await mkdir(chosen, { recursive: true })
  const terminal = await create({ folderPath: chosen, name: 'Terminal' })
  const { standaloneTerminal: _none, ...older } = terminal
  const shared = { ...older, folderPath: join(state.root, 'threads', 'home'), name: 'Renamed' }
  expect(isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(terminal))).toBe(true)
  expect(isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(shared))).toBe(false)
})

it('refuses a Windows path without a drive, which means whichever drive Orca runs from', async () => {
  const { create, folders } = setup()
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    for (const folderPath of ['/Users/example', '\\Users']) {
      await expect(create({ folderPath })).rejects.toThrow('folder_workspace_path_missing')
    }
  } finally {
    platform.mockRestore()
  }
  expect(folders).toEqual([])
})
