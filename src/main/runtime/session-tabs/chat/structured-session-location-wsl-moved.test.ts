// A moved project's chat keeps the location its retained row gave it once that row is gone.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { WorktreeSet } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  MOVED_REPO,
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { agentSessionPinnedLaunchDirectory } from '../../agent-session/records/agent-session-record-launch-directory'
import { resolveAgentSessionLaunchDirectory } from '../../agent-session/launch/agent-session-launch-directory'
import * as driveKinds from '../../../wsl/filesystem/drive-letter-kinds'
import { wslMovedChatCheckpointFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import {
  wslMovedChatFolder,
  wslMovedChatLaunchFolder,
  wslMovedChatPinnedFolder
} from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { loadWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { repo } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { WORKTREE_SET_METHOD } from '../../rpc/methods/workspaces/worktree-set-method'
import { OrcaRuntimeService } from '../../orca-runtime'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, stat: vi.fn(actual.stat) }
})

class LocationProbe extends OrcaRuntimeService {
  location(selector: string) {
    return this.resolveStructuredAgentSessionLocation(selector)
  }

  launchFolder(workspaceId: string) {
    return this.structuredAgentCatalogDependencies().resolveWorkspacePath(workspaceId)
  }
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

async function movedRuntime(project?: Parameters<typeof seedRecordedWslMove>[0]) {
  cleanups.push((await seedRecordedWslMove(project)).cleanup)
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-location-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(closeTrackedTopologyStores)
  const store = await openTopologyStore(dir)
  return { store, runtime: new LocationProbe(store) }
}

it("gives a moved chat the same location with its retained row and after that row's removal", async () => {
  const { store, runtime } = await movedRuntime()
  store.addRepo(repo('repo-1', MOVED_REPO_PATH))
  const resolve = vi.spyOn(runtime, 'resolveRuntimeFileTarget')
  // What the retained row resolves to; the checkout itself is not on this test machine.
  const target = {
    worktree: { id: MOVED_REPO_WORKTREE_ID, path: MOVED_REPO_PATH, repoId: 'repo-1' },
    executionHostId: 'local' as const
  }
  resolve.mockResolvedValueOnce(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the location reads only these target fields.
    target as Awaited<ReturnType<typeof runtime.resolveRuntimeFileTarget>>
  )
  const withRow = await runtime.location(`id:${MOVED_REPO_WORKTREE_ID}`)

  store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })
  resolve.mockRestore()

  await expect(runtime.location(`id:${MOVED_REPO_WORKTREE_ID}`)).resolves.toEqual(withRow)
})

it('continues a moved chat in its old folder once its row is gone', async () => {
  const { runtime } = await movedRuntime()
  await expect(runtime.launchFolder(MOVED_REPO_WORKTREE_ID)).resolves.toBe(MOVED_REPO_PATH)
})

const Z_SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const Z_REPO = { ...MOVED_REPO, path: 'Z:\\repo-1' }
const Z_WORKSPACE = { ...Z_REPO, kind: 'folder' as const, id: 'folder-1' }

async function movedThroughDrive(kind: string, row: string) {
  const isWorkspace = kind === 'folder workspace'
  const seeded = await seedRecordedWslMove(isWorkspace ? Z_WORKSPACE : Z_REPO, {
    mappedDrives: [{ letter: 'Z', share: Z_SHARE }]
  })
  // The answer saved before the letter changed.
  lastKnownWslMappedDrives.set('Z', { share: Z_SHARE, at: 0 })
  cleanups.push(seeded.cleanup, () => void lastKnownWslMappedDrives.delete('Z'))
  const repoRow: Repo = {
    ...repo('repo-1', 'Z:\\repo-1'),
    kind: kind === 'folder project' ? 'folder' : 'git'
  }
  const rows = {
    getRepos: () => (row === 'kept' && !isWorkspace ? [repoRow] : []),
    getFolderWorkspaces: () =>
      row === 'kept' && isWorkspace ? [folderRow('local', 'Z:\\repo-1')] : []
  }
  const workspaceId = isWorkspace ? 'folder:folder-1' : 'repo-1::Z:\\repo-1'
  const resume = (launchDirectory?: string) =>
    resolveAgentSessionLaunchDirectory(
      {
        store: { pinLaunchDirectory: vi.fn() },
        resolveWorkspacePath: async (id) => wslMovedChatFolder(rows, id) ?? 'Z:\\repo-1'
      },
      agentSessionRecordFixture({
        sessionId: 'chat',
        location: { workspaceId },
        ...(launchDirectory ? { launchDirectory } : {})
      })
    )
  return { ...seeded, workspaceId, resume, folder: () => wslMovedChatFolder(rows, workspaceId) }
}

/** What Windows says of the letter at resume. */
function windowsSays(share: string | null) {
  vi.spyOn(driveKinds, 'classifyDriveLetters').mockResolvedValue([])
  vi.spyOn(driveKinds, 'driveLetterShareThisSession').mockReturnValue(share)
}

const UBUNTU_FOLDER = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'

describe.each([
  ['git repo', 'kept'],
  ['git repo', 'gone'],
  ['folder project', 'kept'],
  ['folder project', 'gone'],
  ['folder workspace', 'kept'],
  ['folder workspace', 'gone']
])('a chat moved through a drive letter (%s, row %s)', (kind, row) => {
  it.each([
    ['unchanged', Z_SHARE, 'Z:\\repo-1'],
    ['in another distro', '\\\\wsl.localhost\\Debian\\home\\dev', UBUNTU_FOLDER],
    ['differing only in case', '\\\\wsl.localhost\\Ubuntu\\home\\Dev', UBUNTU_FOLDER],
    ['gone', null, UBUNTU_FOLDER]
  ])('resumes in its own distro with the letter %s', async (_letter, share, expected) => {
    const { resume } = await movedThroughDrive(kind, row)
    windowsSays(share)
    await expect(resume()).resolves.toBe(expected)
  })

  it.each([
    ['still names its share', Z_SHARE, 'Z:\\repo-1\\app'],
    ['leads elsewhere', '\\\\wsl.localhost\\Debian\\home\\dev', `${UBUNTU_FOLDER}\\app`],
    ['was not looked up this session', null, `${UBUNTU_FOLDER}\\app`]
  ])(
    'reads a pinned sub-folder in its own distro when the letter %s',
    async (_l, share, folder) => {
      const { workspaceId } = await movedThroughDrive(kind, row)
      windowsSays(share)
      const record = agentSessionRecordFixture({
        sessionId: 'chat',
        location: { workspaceId },
        launchDirectory: 'Z:\\repo-1\\app'
      })
      expect(agentSessionPinnedLaunchDirectory(record)).toBe(folder)
    }
  )

  it('resumes a chat pinned to a sub-folder in its own distro once the letter leads elsewhere', async () => {
    const { resume } = await movedThroughDrive(kind, row)
    windowsSays('\\\\wsl.localhost\\Debian\\home\\dev')
    const directory = await fs.stat(tmpdir())
    vi.mocked(fs.stat).mockResolvedValueOnce(directory)
    await expect(resume('Z:\\repo-1\\app')).resolves.toBe(`${UBUNTU_FOLDER}\\app`)
  })

  it("keeps the chat's file checkpoints on the share its letter named at the move", async () => {
    const { workspaceId } = await movedThroughDrive(kind, row)
    expect(
      wslMovedChatCheckpointFolder({ executionHostId: 'local', workspaceId }, 'Z:\\repo-1\\app')
    ).toBe(`${UBUNTU_FOLDER}\\app`)
  })

  it('reads its own distro when nothing was ever learned of the letter', async () => {
    const { folder } = await movedThroughDrive(kind, row)
    lastKnownWslMappedDrives.delete('Z')
    expect(folder()).toBe(UBUNTU_FOLDER)
  })
})

// The distro only mounts C:, so the chat's folder must stay the Windows one, off the distro's share.
it.each(['kept', 'gone'])(
  'keeps a chat in its own folder on a Windows drive (row %s)',
  async (row) => {
    const folder = 'C:\\trees\\wt'
    const workspaceId = `repo-1::${folder}`
    const seeded = await seedRecordedWslMove(MOVED_REPO, {
      driveFolders: [{ letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder }]
    })
    cleanups.push(seeded.cleanup)
    windowsSays(null)
    const rows = { getRepos: () => (row === 'kept' ? [repo('repo-1', MOVED_REPO_PATH)] : []) }
    const moved = wslMovedChatFolder(rows, workspaceId)
    expect(moved).toBe(row === 'gone' ? folder : null)
    await expect(wslMovedChatLaunchFolder(workspaceId, `${folder}\\app`)).resolves.toBeNull()
    expect(wslMovedChatPinnedFolder(workspaceId, folder)).toBe(folder)
    expect(wslMovedChatCheckpointFolder({ executionHostId: 'local', workspaceId }, folder)).toBe(
      folder
    )
  }
)

it('refuses to resume a chat moved through a drive letter when the move journal is unreadable', async () => {
  const { resume, userDataPath, workspaceId } = await movedThroughDrive('folder workspace', 'kept')
  windowsSays(Z_SHARE)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeFileSync(join(userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
  loadWslMoveFence(userDataPath)
  await expect(resume()).rejects.toMatchObject({ reason: 'launchPreparationFailed' })
  expect(
    wslMovedChatCheckpointFolder({ executionHostId: 'local', workspaceId }, 'Z:\\repo-1')
  ).toBeNull()
})

it("never resolves the host's own workspaces, or any other path, to the moved local chat", async () => {
  const { store, runtime } = await movedRuntime()
  store.addRepo({ ...repo('repo-1', '/home/dev/repo-1'), executionHostId: 'runtime:wsl-ubuntu' })

  for (const workspaceId of ['repo-1::/home/dev/repo-1', 'repo-1::/anything']) {
    const result = await runtime.location(`id:${workspaceId}`).catch((error: unknown) => error)
    expect(result).not.toMatchObject({ executionHostId: 'local' })
  }
})

it("applies a read acknowledgement for a moved chat's workspace without its row", async () => {
  const { runtime } = await movedRuntime()
  // The journal worker is not built for unit tests; its reads are not what this checks.
  const reads = { workspaceAttentionReads: async () => [] }
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the acknowledgement reads only this member.
    reads as unknown as Awaited<ReturnType<typeof runtime.openAgentSessionRecordStore>>
  )
  const acknowledge = vi
    .spyOn(runtime, 'acknowledgeNotificationAttention')
    .mockImplementation(() => {})

  const call = WORKTREE_SET_METHOD.handler(
    WorktreeSet.parse({
      worktree: `id:${MOVED_REPO_WORKTREE_ID}`,
      isUnread: false,
      acknowledgeAttention: true
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the runtime and caller scope.
    { runtime } as unknown as Parameters<typeof WORKTREE_SET_METHOD.handler>[1]
  )

  await expect(call).rejects.toThrow()
  expect(acknowledge).toHaveBeenCalledWith(
    expect.objectContaining({ worktree: expect.objectContaining({ executionHostId: 'local' }) }),
    undefined
  )
})

const MOVED_FOLDER_PATH = '\\\\wsl.localhost\\Ubuntu\\srv\\folder-1'

function folderRow(executionHostId: FolderWorkspace['executionHostId'], folderPath: string) {
  const row: FolderWorkspace = {
    id: 'folder-1',
    projectGroupId: 'group-1',
    name: 'Folder one',
    folderPath,
    executionHostId,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  return row
}

it("resolves a moved folder's chat with its rows gone, and never as its host twin", async () => {
  const { store, runtime } = await movedRuntime({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'Folder one',
    path: MOVED_FOLDER_PATH,
    distro: 'Ubuntu'
  })
  // Set after load: load normalization would re-home a host folder row to this computer.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test only replaces the loaded folder rows.
  const state = (store as unknown as { state: PersistedState }).state
  const selector = 'id:folder:folder-1'

  state.folderWorkspaces = [folderRow('local', MOVED_FOLDER_PATH)]
  const resolve = vi.spyOn(runtime, 'resolveRuntimeFileTarget')
  const target = {
    worktree: { id: 'folder:folder-1', path: MOVED_FOLDER_PATH, repoId: '' },
    executionHostId: 'local' as const
  }
  resolve.mockResolvedValueOnce(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the location reads only these target fields; the UNC folder is not on this machine.
    target as Awaited<ReturnType<typeof runtime.resolveRuntimeFileTarget>>
  )
  const withRow = await runtime.location(selector)
  resolve.mockRestore()

  state.folderWorkspaces = []
  await expect(runtime.location(selector)).resolves.toEqual(withRow)
  expect(withRow).toEqual({
    executionHostId: 'local',
    wslDistro: 'Ubuntu',
    workspaceId: 'folder:folder-1',
    workspaceKind: 'folder'
  })

  // The host's twin row names the same key; the selector is its, never the moved local chat's.
  state.folderWorkspaces = [folderRow('runtime:wsl-ubuntu', '/srv/folder-1')]
  const twin = await runtime.location(selector).catch((error: unknown) => error)
  expect(twin).not.toEqual(withRow)
})
