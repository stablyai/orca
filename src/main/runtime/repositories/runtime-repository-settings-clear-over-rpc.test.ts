import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  createRepoUpdateSchema,
  repoUpdateForRuntimeRpc
} from '../../../shared/rpc-contract/projects/repo-update-params'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RuntimeRepositorySettingsController } from './runtime-repository-settings-controller'

vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: async () => undefined
}))

const RepoUpdate = createRepoUpdateSchema({})

/** A host project whose worktree location was set. */
async function updateOverRpc(changes: Record<string, unknown>): Promise<Repo> {
  const repo: Repo = {
    id: 'repo-1',
    path: '/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    kind: 'git',
    worktreeBaseRef: 'origin/release',
    worktreeBasePath: '/worktrees'
  }
  const store = {
    getRepo: () => repo,
    updateRepo: (row: Repo, next: Partial<Repo>) => Object.assign(row, next)
  }
  const controller = new RuntimeRepositorySettingsController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: update reaches only getRepo and updateRepo.
    getStore: () => store as unknown as RuntimeStore,
    resolveRepo: async () => repo,
    forgetTerminalTopology: () => undefined,
    invalidateResolvedWorktrees: () => undefined,
    invalidateWorktreeScan: () => undefined,
    notifyReposChanged: () => undefined,
    notifyWorktreesChanged: () => undefined
  })
  // What the renderer puts on the wire, as the host's JSON transport and RPC schema read it.
  const wire = JSON.parse(JSON.stringify({ updates: repoUpdateForRuntimeRpc(changes) }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repo.update handler passes the parsed updates with the same cast.
  const updates = RepoUpdate.parse(wire).updates as Parameters<typeof controller.update>[1]
  return controller.update(repo.id, updates)
}

describe("clearing a host project's worktree location over RPC", () => {
  it('"Use global" clears the worktree location', async () => {
    expect((await updateOverRpc({ worktreeBasePath: undefined })).worktreeBasePath).toBeUndefined()
  })

  it('leaves the location alone when an update does not name it', async () => {
    const updated = await updateOverRpc({ displayName: 'renamed' })

    expect(updated).toMatchObject({
      displayName: 'renamed',
      worktreeBaseRef: 'origin/release',
      worktreeBasePath: '/worktrees'
    })
  })
})
