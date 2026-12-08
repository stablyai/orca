// A moved project's chat keeps the location its retained row gave it once that row is gone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WorktreeSet } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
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
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

async function movedRuntime() {
  cleanups.push((await seedRecordedWslMove()).cleanup)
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
