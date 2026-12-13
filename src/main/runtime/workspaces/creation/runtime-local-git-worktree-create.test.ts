// A create awaits its base refresh, the prepared checkout and Git's base resolution after it was approved,
// so the caller's approval is asked again at each of them: a caller refused or ended meanwhile gets no
// workspace at all.
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { createRuntimeLocalGitWorktree } from './runtime-local-git-worktree-create'

/** What the prepared checkout's handover was given; a test reads one hook out of it. */
type PreparedWaitArgs = { beforeAdoption?: () => void }

const git = vi.hoisted(() => {
  // What the plain add was last given, kept untyped: a test reads one hook out of it.
  const addOptions: { given: unknown } = { given: undefined }
  return {
    addWorktree: vi.fn(async (..._options: unknown[]) => ({})),
    preparedWait: vi.fn((_args: PreparedWaitArgs) => {}),
    addOptions
  }
})

vi.mock('../../../git/worktrees/creation/worktree-add', () => ({ addWorktree: git.addWorktree }))
vi.mock('../../../git/worktrees/creation/worktree-sparse-add', () => ({
  addSparseWorktree: vi.fn()
}))
vi.mock('../../../workspaces/creation/preparation/worktree-create-preparation', () => ({
  consumePreparedWorktreeCreate: vi.fn(async (args: PreparedWaitArgs) => {
    git.preparedWait(args)
    return { status: 'miss', reason: 'not_prepared' }
  })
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
  git.addWorktree.mockImplementation(async (...options: unknown[]) => {
    git.addOptions.given = options[6]
    return {}
  })
  git.preparedWait.mockClear()
  git.preparedWait.mockImplementation(() => {})
  git.addOptions.given = undefined
})

const revoked = (): never => {
  throw new Error('plugin_approval_revoked')
}

/** An approval the test withdraws by setting its state's `approved` to false. */
function approval() {
  const state = { approved: true }
  return {
    state,
    beforeEffect: () => {
      if (!state.approved) {
        revoked()
      }
    }
  }
}

const isStartCheck = (value: unknown): value is () => boolean => typeof value === 'function'

/** The check Git was given in these options, if they carry one. */
function canStartOf(options: unknown): (() => boolean) | undefined {
  const canStart: unknown =
    typeof options === 'object' && options !== null && 'canStart' in options
      ? options.canStart
      : undefined
  return isStartCheck(canStart) ? canStart : undefined
}

type Waits = {
  duringBaseRefresh?: () => void
  duringPreparedWait?: (args: PreparedWaitArgs) => void
  /** What the caller's own Git options answer when asked whether a command may start. */
  localCanStart?: () => boolean
}

/** A create that owes one Git write; each hook runs in the await it names. */
function create(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'>,
  waits: Waits = {}
): Promise<unknown> {
  git.preparedWait.mockImplementation((args) => waits.duringPreparedWait?.(args))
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
    localWorktreeGitOptions: waits.localCanStart ? { canStart: waits.localCanStart } : {},
    baseRefRefresh: {
      finish: async () => {
        waits.duringBaseRefresh?.()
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
  const { state, beforeEffect } = approval()

  await expect(
    create({ beforeEffect }, { duringBaseRefresh: () => (state.approved = false) })
  ).rejects.toThrow('plugin_approval_revoked')

  expect(git.addWorktree).not.toHaveBeenCalled()
})

it('runs no Git write once its request ended while its base settled', async () => {
  const request = new AbortController()

  await expect(
    create(
      { signal: request.signal },
      { duringBaseRefresh: () => request.abort(new Error('request_aborted')) }
    )
  ).rejects.toThrow('request_aborted')

  expect(git.addWorktree).not.toHaveBeenCalled()
})

it('runs no Git write once its caller is refused while the prepared checkout was awaited', async () => {
  const { state, beforeEffect } = approval()

  await expect(
    create({ beforeEffect }, { duringPreparedWait: () => (state.approved = false) })
  ).rejects.toThrow('plugin_approval_revoked')

  expect(git.addWorktree).not.toHaveBeenCalled()
})

it('asks its caller again where a ready checkout would be written into place', async () => {
  const { state, beforeEffect } = approval()
  let atHandover: (() => void) | undefined

  await create(
    { beforeEffect },
    { duringPreparedWait: (args) => (atHandover = args.beforeAdoption) }
  )

  expect(atHandover).toBeTypeOf('function')
  state.approved = false
  expect(() => atHandover!()).toThrow('plugin_approval_revoked')
})

it('gives Git a check that refuses a command once its caller is', async () => {
  const { state, beforeEffect } = approval()
  let mayStart: (() => boolean) | undefined
  git.addWorktree.mockImplementation(async (...options: unknown[]) => {
    mayStart = canStartOf(options[6])
    state.approved = false
    mayStart?.()
    return {}
  })

  await expect(create({ beforeEffect })).rejects.toThrow('plugin_approval_revoked')

  expect(mayStart).toBeTypeOf('function')
})

it('lets a command start while its caller is approved, unless its own options refuse', async () => {
  let own = false

  await create({ beforeEffect: () => {} }, { localCanStart: () => own })

  const mayStart = canStartOf(git.addOptions.given)
  expect(mayStart).toBeTypeOf('function')
  expect(mayStart!()).toBe(false)
  own = true
  expect(mayStart!()).toBe(true)
})
