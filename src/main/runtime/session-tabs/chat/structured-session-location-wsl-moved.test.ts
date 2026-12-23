// A moved project's chat keeps the location its retained row gave it once that row is gone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { WorktreeSet } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  MOVED_REPO,
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { resolveAgentSessionLaunchDirectory } from '../../agent-session/launch/agent-session-launch-directory'
import * as mappedDriveShare from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { repo } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { WORKTREE_SET_METHOD } from '../../rpc/methods/workspaces/worktree-set-method'
import { OrcaRuntimeService } from '../../orca-runtime'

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

it.each(['kept', 'gone'])(
  'continues a moved chat on the share its drive named, once the letter leads elsewhere (row %s)',
  async (row) => {
    const share = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
    const project = { ...MOVED_REPO, path: 'Z:\\repo-1' }
    const seeded = await seedRecordedWslMove(project, { mappedDrives: [{ letter: 'Z', share }] })
    cleanups.push(seeded.cleanup)
    lastKnownWslMappedDrives.set('Z', { share, at: 0 })
    cleanups.push(() => void lastKnownWslMappedDrives.delete('Z'))
    const rows = { getRepos: () => (row === 'kept' ? [repo('repo-1', project.path)] : []) }
    const folder = () =>
      resolveAgentSessionLaunchDirectory(
        {
          store: { pinLaunchDirectory: vi.fn() },
          resolveWorkspacePath: async (id) => wslMovedChatFolder(rows, id) ?? project.path
        },
        agentSessionRecordFixture({
          sessionId: 'chat',
          location: { workspaceId: 'repo-1::Z:\\repo-1' }
        })
      )
    // Windows answers at resume; the last answer still names the old share.
    const ask = vi.spyOn(mappedDriveShare, 'readWslMappedDriveShareNow')
    ask.mockResolvedValue({ share })
    await expect(folder()).resolves.toBe(project.path)

    ask.mockImplementation(async () => {
      lastKnownWslMappedDrives.set('Z', { share: null, at: 0 })
      return { share: null }
    })
    await expect(folder()).resolves.toBe(MOVED_REPO_PATH)
  }
)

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
