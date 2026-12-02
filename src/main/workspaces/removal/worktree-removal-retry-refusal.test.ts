// Real retry admission and settlement: a typed refusal from a retried job reaches every waiting caller.
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeIpcContext } from '../../ipc/worktrees/worktree-ipc-context'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { WorktreeSessionTeardownRefusal } from '../../../shared/worktree/removal/session-teardown-refusal'

type Holder = {
  runs: number
  /** Hold the job until the test releases it; otherwise it refuses at once, before a caller's late lookup. */
  hold: boolean
  release: null | (() => void)
  refusal: WorktreeSessionTeardownRefusal | null
}
const holder = vi.hoisted((): Holder => ({ runs: 0, hold: false, release: null, refusal: null }))

// The job body is the only stub on the removal path: it refuses as session teardown would.
vi.mock('../../runtime/workspaces/removal/runtime-interrupted-local-worktree-removal', () => ({
  interruptedLocalWorktreeRemovalJob: () => ({
    run: async () => {
      holder.runs += 1
      if (holder.hold) {
        await new Promise<void>((resolve) => (holder.release = resolve))
      }
      throw holder.refusal
    },
    publish: () => {}
  })
}))
// Git listing is the transport: the checkout is no longer registered, so the recorded retry runs.
vi.mock('../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listWorktreesStrict: async () => []
}))
const listing = vi.hoisted((): { gate: null | Promise<void> } => ({ gate: null }))
vi.mock('../../runtime/workspaces/removal/workspace-removal-modules', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveWorktreeRemovalRepoOwner: () => ({ kind: 'resolved', repo: REPO }),
  resolveWorktreeRemovalRoute: () => ({ kind: 'local' }),
  listWorktreesOnRemovalRoute: async () => {
    await listing.gate
    return { localWorktreeGitOptions: {}, registeredWorktrees: [] }
  },
  resolveWorktreeRemovalMetadata: () => undefined,
  findRegisteredWorktreeReleasingDiedAddLock: async () => undefined
}))
vi.mock('../../runtime/workspaces/removal/workspace-registration-removal', () => ({
  removeOrphanOrFolderWorktree: async () => null
}))

import { executeWorktreeRemoval } from '../../ipc/worktrees/removal/execute-worktree-removal'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredSessionTeardownRefusal } from '../../runtime/workspaces/removal/structured-session-worktree-teardown'
import { loadWorktreeRemovalRecords } from './worktree-background-removal'
import {
  finishAcceptedWorktreeRemoval,
  settlementsByWorktreeId
} from './worktree-removal-settlement'
import { writeWorktreeRemovalRecords } from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from './worktree-removal-table'

const REPO: Repo = {
  id: 'repo-1',
  path: '/work/repo',
  displayName: 'repo',
  badgeColor: '',
  addedAt: 0,
  executionHostId: LOCAL_EXECUTION_HOST_ID
}
const PATH = '/work/repo-feature'
const ID = `repo-1::${PATH}`
const TARGET: RuntimeWorktreeRemovalTarget = { id: ID, repoId: REPO.id, path: PATH }

const store = {
  getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
  getRepos: () => [REPO],
  getWorktreeMeta: () => undefined,
  getAllWorktreeMeta: () => ({}),
  getSettings: () => ({ workspaceDir: '/tmp/workspaces' })
}

let recordsDir = ''

beforeEach(async () => {
  holder.runs = 0
  holder.hold = false
  holder.release = null
  holder.refusal = structuredSessionTeardownRefusal(ID, [
    { sessionId: 's1', agent: 'codex', status: 'unverifiable' }
  ])
  listing.gate = null
  recordsDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-retry-refusal-')))
  // A failed delete already moved the checkout to trash; only the recorded leftover remains.
  await writeWorktreeRemovalRecords(recordsDir, () => [
    {
      worktreeId: ID,
      repoId: REPO.id,
      repoPath: REPO.path,
      worktreePath: PATH,
      trashPath: join(recordsDir, '.orca-trash-00000000-0000-4000-8000-000000000000'),
      branch: 'feature',
      head: 'abc',
      deleteBranch: false,
      force: false,
      requestedAt: 0,
      failure: { message: 'previous delete failed', failedAt: 0 }
    }
  ])
  await loadWorktreeRemovalRecords(recordsDir)
  expect(failedWorktreeRemovals.has(ID)).toBe(true)
})

afterEach(async () => {
  holder.release?.()
  await vi.waitFor(() => expect(pendingWorktreeRemovals.has(ID)).toBe(false))
  failedWorktreeRemovals.delete(ID)
  await closeWorktreeRemovalRecords()
  await removeTree(recordsDir)
})

/** Lets a held job refuse, then waits until it has cleared the entries a late id lookup would read. */
async function settleJob(): Promise<void> {
  if (holder.hold) {
    await vi.waitFor(() => expect(holder.release).not.toBeNull())
    holder.release!()
  }
  await vi.waitFor(() => expect(settlementsByWorktreeId.has(ID)).toBe(false))
}

function runtime(): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal reads only the repo, meta and settings fields defined above.
  const service = new OrcaRuntimeService(store as unknown as RuntimeStore)
  vi.spyOn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exposes the private resolver so the test can pin the target.
    service as unknown as { resolveWorktreeRemovalTarget: () => Promise<unknown> },
    'resolveWorktreeRemovalTarget'
  ).mockResolvedValue(TARGET)
  return service
}

describe('retried removal refusal', () => {
  it('IPC: the accepted reply keeps the retry’s completion after the job clears its entry', async () => {
    holder.hold = true
    const accepted = await executeWorktreeRemoval(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local retry path reads only the store; runtime and options stay unused.
      { store, runtime: {}, options: {} } as unknown as WorktreeIpcContext,
      { worktreeId: ID },
      REPO,
      REPO.id,
      PATH,
      LOCAL_EXECUTION_HOST_ID
    )
    expect(accepted).toEqual({ removing: true })
    await settleJob()
    await expect(finishAcceptedWorktreeRemoval(accepted, ID)).rejects.toBe(holder.refusal)
    expect(holder.refusal).toBeInstanceOf(WorktreeSessionTeardownRefusal)
  })

  it('runtime: the first waiting caller and an in-flight joiner both get the typed refusal', async () => {
    let openListing!: () => void
    listing.gate = new Promise<void>((resolve) => (openListing = resolve))
    const service = runtime()
    const options = { waitForBackgroundRemoval: true }
    const first = service.removeManagedWorktree(`id:${ID}`, options)
    // The joiner arrives while the first caller still lists worktrees, so no pending entry exists yet.
    const joiner = service.removeManagedWorktree(`id:${ID}`, options)
    const outcomes = Promise.allSettled([first, joiner])
    await new Promise((resolve) => setTimeout(resolve, 0))
    openListing()
    const [firstOutcome, joinerOutcome] = await outcomes
    expect(firstOutcome).toEqual({ status: 'rejected', reason: holder.refusal })
    expect(joinerOutcome).toEqual({ status: 'rejected', reason: holder.refusal })
    // One retry ran: the joiner shared the first caller's acceptance.
    expect(holder.runs).toBe(1)
  })

  it('runtime: a caller that waits only for acceptance gets it, with no unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const accepted = await runtime().removeManagedWorktree(`id:${ID}`, {
        waitForBackgroundRemoval: false
      })
      expect(accepted).toEqual({ removing: true })
      await settleJob()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
