import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../../ipc/worktrees/worktree-ipc-context'
import { registerWorktreeRemovalHandlers } from '../../ipc/worktrees/removal/register-worktree-removal-handlers'
import { removeRuntimeRegisteredLocalWorktree } from '../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
import { structuredSessionTeardownRefusal } from '../../runtime/workspaces/removal/structured-session-worktree-teardown'
import { runSerializedWorktreeRemovalAcceptance } from './worktree-removal-acceptance-queue'
import {
  acceptedWith,
  addPendingRemoval,
  finishAcceptedWorktreeRemoval,
  settlementsByWorktreeId
} from './worktree-removal-settlement'
import { pendingWorktreeRemovals } from './worktree-removal-table'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

const REPO = { id: 'repo-1', path: '/work/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }
const ID = 'repo-1::/work/repo-feature'

function pendingRemoval() {
  return addPendingRemoval({
    worktreeId: ID,
    repoId: REPO.id,
    repoPath: REPO.path,
    worktreePath: '/work/repo-feature',
    branch: 'feature',
    head: 'abc',
    deleteBranch: false,
    force: false,
    requestedAt: 0
  })
}

/** The job runner clears its entries as soon as it settles, before any late joiner looks them up. */
function clearSettlementEntries(): void {
  settlementsByWorktreeId.delete(ID)
  pendingWorktreeRemovals.delete(ID)
}

const refusal = structuredSessionTeardownRefusal(ID, [
  { sessionId: 's1', agent: 'codex', status: 'unverifiable' }
])

afterEach(() => {
  clearSettlementEntries()
})

describe('accepted completion', () => {
  it('keeps the exact completion after the settlement entry is gone', async () => {
    const completion = Promise.reject(refusal)
    completion.catch(() => {})
    const accepted = acceptedWith(completion)
    expect(accepted).toEqual({ removing: true })
    // First caller and in-flight joiner share the accepted object, so both see the refusal.
    await expect(finishAcceptedWorktreeRemoval(accepted, ID)).rejects.toBe(refusal)
    await expect(finishAcceptedWorktreeRemoval(accepted, ID)).rejects.toBe(refusal)
    await expect(finishAcceptedWorktreeRemoval({ removing: true }, ID)).resolves.toEqual({})
  })

  it('returns the refusal from the IPC second pending check as a tagged reply', async () => {
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
    const ipc: IpcHandleRegistrar = {
      handle: (channel, listener) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test invokes each handler with the event and request shape it registered for.
        handlers.set(channel, listener as (...args: unknown[]) => Promise<unknown>)
    }
    const store = {
      getRepos: () => [REPO],
      getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
      getWorktreeMeta: () => undefined
    }
    registerWorktreeRemovalHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the remove handler reads only the store, the lifecycle slot and the in-flight map.
      {
        store,
        runtime: { workspaceLifecycle: null },
        worktreeRemovalsInFlight: new Map()
      } as unknown as WorktreeIpcContext,
      ipc
    )
    let releaseQueue!: () => void
    // Another removal holds this repo's acceptance turn, so the handler passes its first check.
    void runSerializedWorktreeRemovalAcceptance(
      REPO.path,
      () => new Promise<void>((resolve) => (releaseQueue = resolve))
    )
    const reply = handlers.get('worktrees:remove')!({}, { worktreeId: ID })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Another client's removal is accepted while this request waits for its turn.
    const settlement = pendingRemoval()
    releaseQueue()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The handler now awaits acceptance holding that pending result; the job settles and clears its entry first.
    void settlement.accepted.then(() => {
      clearSettlementEntries()
      settlement.reject(refusal)
    })
    settlement.accept()
    expect(await reply).toEqual({
      worktreeSessionTeardownRefusal: { message: refusal.message, data: refusal.data }
    })
  })

  it('carries the runtime late join’s completion to waiting callers only', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const settlement = pendingRemoval()
      settlement.accept()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the late join returns before any other removal argument is read.
      const accepted = await removeRuntimeRegisteredLocalWorktree({
        repo: REPO,
        target: { id: ID, repoId: REPO.id, path: '/work/repo-feature' },
        requestedDeleteBranch: undefined
      } as unknown as Parameters<typeof removeRuntimeRegisteredLocalWorktree>[0])
      // A caller that waits only for acceptance gets the plain acceptance reply.
      expect(accepted).toEqual({ removing: true })
      clearSettlementEntries()
      settlement.reject(refusal)
      await expect(finishAcceptedWorktreeRemoval(accepted, ID)).rejects.toBe(refusal)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
