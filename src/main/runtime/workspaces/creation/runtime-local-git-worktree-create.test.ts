// A create awaits its base refresh after it was approved, so the caller's approval is asked once more
// where the Git write starts: a caller refused or ended meanwhile gets no workspace at all.
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { createRuntimeLocalGitWorktree } from './runtime-local-git-worktree-create'

const git = vi.hoisted(() => ({ addWorktree: vi.fn(async () => ({})) }))

vi.mock('../../../git/worktrees/creation/worktree-add', () => ({ addWorktree: git.addWorktree }))
vi.mock('../../../git/worktrees/creation/worktree-sparse-add', () => ({
  addSparseWorktree: vi.fn()
}))
vi.mock('../creation/preparation/worktree-create-preparation', () => ({
  consumePreparedWorktreeCreate: vi.fn(async () => ({ status: 'miss', reason: 'not_prepared' }))
}))
vi.mock('../../../ipc/worktrees/creation/created-worktree-reconciliation', () => ({
  resolveCreatedWorktree: vi.fn(async () => ({
    created: { branch: 'review', path: '/ws/review' },
    worktrees: [],
    listingComplete: false
  }))
}))
vi.mock('../../../ipc/worktrees/listing/orca-worktree-mutation-echo', () => ({
  runOrcaWorktreeMutation: (_repoId: string, mutate: () => unknown) => mutate()
}))
vi.mock('../../../workspaces/removal/retirement/worktree-name-retirement', () => ({
  failedWorktreeCreationNeedsRetirement: () => false,
  retireGeneratedWorktreeName: vi.fn()
}))

beforeEach(() => {
  git.addWorktree.mockClear()
})

const revoked = (): never => {
  throw new Error('plugin_approval_revoked')
}

/** A create that owes one Git write; `duringBaseRefresh` runs in the last await before it. */
function create(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'>,
  duringBaseRefresh: () => void = () => {}
): Promise<unknown> {
  return createRuntimeLocalGitWorktree({
    request: { repoSelector: 'id:repo-1', name: 'review', ...request },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Git write reads only the repo's id and path.
    repo: { id: 'repo-1', path: '/repo' } as Repo,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a name this create did not generate stores nothing.
    store: {} as RuntimeStore,
    settings: {
      workspaceDir: '/ws',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false
    },
    base: { baseBranch: 'main', remoteTrackingBase: null, deferredRefresh: null },
    workspaceRoot: '/ws',
    branchName: 'review',
    worktreePath: '/ws/review',
    checkoutExistingBranch: false,
    localWorktreeGitOptions: {},
    baseRefRefresh: {
      finish: async () => {
        duringBaseRefresh()
        return undefined
      }
    },
    rearm: { fire: () => {} },
    timing: createWorktreeCreateTimingRecorder()
  })
}

it('runs the Git write for a caller still approved once its base settled', async () => {
  await create({ beforeEffect: () => {} })

  expect(git.addWorktree).toHaveBeenCalledTimes(1)
})

it('runs no Git write once its caller is refused while its base settled', async () => {
  let approved = true

  await expect(
    create(
      {
        beforeEffect: () => {
          if (!approved) {
            revoked()
          }
        }
      },
      () => {
        approved = false
      }
    )
  ).rejects.toThrow('plugin_approval_revoked')

  expect(git.addWorktree).not.toHaveBeenCalled()
})

it('runs no Git write once its request ended while its base settled', async () => {
  const request = new AbortController()

  await expect(
    create({ signal: request.signal }, () => request.abort(new Error('request_aborted')))
  ).rejects.toThrow('request_aborted')

  expect(git.addWorktree).not.toHaveBeenCalled()
})
