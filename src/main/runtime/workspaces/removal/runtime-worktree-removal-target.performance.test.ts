import { expect, it, vi } from 'vitest'
import * as worktreeId from '../../../../shared/worktree/id'
import * as crossPlatformPath from '../../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { translateWslOutputPath } from '../../../git/command-runner/host-routing/wsl-path-translation'
import { settleWslAutomountRoot } from '../../../wsl/filesystem/wsl-automount-root'
import * as Owners from '../../../workspaces/removal/worktree-removal-repo-owner'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const repo: Repo = {
  id: 'owner',
  path: '/work/project',
  displayName: 'project',
  badgeColor: '',
  addedAt: 1
}
const unrelated: Repo = { ...repo, id: 'unrelated', path: '/work/unrelated' }

function checkout(path: string): GitWorktreeInfo {
  return {
    path,
    head: '1234567',
    branch: 'refs/heads/topic',
    isBare: false,
    isMainWorktree: false
  }
}

class RemovalRuntime extends OrcaRuntimeService {
  fleetProjections = 0

  constructor(
    private readonly rows: GitWorktreeInfo[],
    owner: Repo = repo
  ) {
    super(partialRuntimeStore({ getProjects: () => [], getRepos: () => [unrelated, owner] }))
  }

  protected override async computeResolvedWorktrees() {
    this.fleetProjections += 1
    return super.computeResolvedWorktrees()
  }

  protected override async listRepoWorktreesForListing(owner: Repo) {
    return {
      ok: true,
      worktrees: owner.id === repo.id ? this.rows : [checkout(unrelated.path)]
    }
  }
}

it.each([750, 7_500])(
  'projects zero fleet snapshots and resolves the owner once with %i rows',
  async (count) => {
    const rows = Array.from({ length: count }, (_, index) => checkout(`/checkouts/topic-${index}`))
    const path = `/checkouts/topic-${count - 1}`
    const id = `${repo.id}::${path}`
    const runtime = new RemovalRuntime(rows)
    const ownerReads = vi.spyOn(Owners, 'resolveWorktreeRemovalRepoOwner')
    try {
      for (const [selector, host] of [
        [`id:${id}`, undefined],
        [`id:${id}`, LOCAL_EXECUTION_HOST_ID],
        [`path:${path}`, undefined]
      ] as const) {
        ownerReads.mockClear()
        const target = await runtime.resolveWorktreeRemovalTarget(selector, host)
        expect(target).toMatchObject({
          id,
          path,
          owner: { kind: 'resolved', repo, ownerCount: 1 }
        })
        expect([runtime.fleetProjections, ownerReads.mock.calls.length]).toEqual([0, 1])
      }
    } finally {
      ownerReads.mockRestore()
    }
  }
)

it.each([750, 7_500])(
  'reuses the cached scan index on repeated unchanged id and path resolutions with %i rows',
  async (count) => {
    const rows = Array.from({ length: count }, (_, index) => checkout(`/checkouts/topic-${index}`))
    const path = `/checkouts/topic-${count - 1}`
    const id = `${repo.id}::${path}`
    let currentRows = rows
    class SwappableRemovalRuntime extends RemovalRuntime {
      protected override async listRepoWorktreesForListing(owner: Repo) {
        return {
          ok: true,
          worktrees: owner.id === repo.id ? currentRows : [checkout(unrelated.path)]
        }
      }
    }
    const runtime = new SwappableRemovalRuntime(rows)
    // First calls populate the WeakMap-cached identity and path indexes for this scan array.
    await runtime.resolveWorktreeRemovalTarget(`id:${id}`, LOCAL_EXECUTION_HOST_ID)
    await runtime.resolveWorktreeRemovalTarget(`path:${path}`, LOCAL_EXECUTION_HOST_ID)

    const idNorms = vi.spyOn(worktreeId, 'worktreeIdentityKey')
    const pathNorms = vi.spyOn(crossPlatformPath, 'normalizeRuntimePathForComparison')
    try {
      await runtime.resolveWorktreeRemovalTarget(`id:${id}`, LOCAL_EXECUTION_HOST_ID)
      await runtime.resolveWorktreeRemovalTarget(`path:${path}`, LOCAL_EXECUTION_HOST_ID)
      // Repeated reads on the same observation normalize only the requested selector/match, never all N rows.
      expect(idNorms.mock.calls.length).toBeLessThan(20)
      expect(pathNorms.mock.calls.length).toBeLessThan(20)

      // A replacement observation rebuilds the index and finds its new row.
      const replacedPath = `/checkouts/replaced-${count}`
      currentRows = [...rows, checkout(replacedPath)]
      const replaced = await runtime.resolveWorktreeRemovalTarget(
        `path:${replacedPath}`,
        LOCAL_EXECUTION_HOST_ID
      )
      expect(replaced).toMatchObject({ id: `${repo.id}::${replacedPath}`, path: replacedPath })
    } finally {
      idNorms.mockRestore()
      pathNorms.mockRestore()
    }
  }
)

it('retains selector spelling rules and returns the listed checkout path', async () => {
  const distro = 'OrcaScopedRemovalTest'
  await settleWslAutomountRoot(distro, { read: async () => '/custom-drives/' })
  const mounted = translateWslOutputPath('/custom-drives/c/dev/Topic', 'C:\\dev\\project', {
    wslDistro: distro
  })
  expect(mounted).toBe('C:/dev/Topic')
  const unicode = '/work/Café '
  const unc = '\\\\wsl.localhost\\Ubuntu\\home\\Topic'
  const owner = { ...repo, connectionId: 'fixture-ssh' }
  const hostId = getRepoExecutionHostId(owner)
  const runtime = new RemovalRuntime([checkout(unicode), checkout(unc), checkout(mounted)], owner)
  for (const [selector, canonical] of [
    ['path:/work//Cafe\u0301 /', unicode],
    ['/work/Café ', unicode],
    ['id:owner::/work/Cafe\u0301 ', unicode],
    ['path://WSL$/UBUNTU/home/Topic/', unc],
    ['id:owner:://WSL$/UBUNTU/home/Topic/', unc],
    ['path:c:/DEV/topic/', mounted],
    ['path:c:\\DEV\\topic\\', mounted],
    ['id:owner::c:/DEV/topic/', mounted],
    ['owner::c:/DEV/topic/', mounted]
  ]) {
    const target = await runtime.resolveWorktreeRemovalTarget(selector, hostId)
    expect(target).toMatchObject({ id: `owner::${canonical}`, path: canonical })
  }
  for (const selector of ['path:/work/Café', 'path:/work/café ', 'path://wsl$/Ubuntu/home/topic']) {
    await expect(runtime.resolveWorktreeRemovalTarget(selector)).rejects.toThrow(
      'selector_not_found'
    )
  }
})
