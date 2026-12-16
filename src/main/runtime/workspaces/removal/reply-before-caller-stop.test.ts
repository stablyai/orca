import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { deleteFolderWorkspaceRow } from '../../repositories/folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from '../../repositories/runtime-project-group-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { withCatalogReads } from '../../construction/test-context/catalog-reads-fixture'
import { tryRemoveRuntimeStaleWorktreeRegistration } from '../catalog/stale-worktree-registration-preflight'
import { getRuntimeWorktreeRemovalOptionsKey } from '../catalog/runtime-worktree-selection'
import { removeRuntimeUnregisteredWorktree } from './runtime-unregistered-worktree-removal'
import { RuntimeWorktreeRemovalInFlight } from './runtime-worktree-removal-in-flight'
import {
  CALLER_STOP_GRACE_MS,
  replyBeforeCallerStop,
  type BeforeCallerStop
} from './reply-before-caller-stop'
installRealWorkerThreadChildProcesses()
const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

/** A folder workspace whose removal records each step, so tests can read reply/stop order. */
function createFolderRemoval(options: { botHome?: boolean } = {}) {
  const steps: string[] = []
  const rawStore = {
    getFolderWorkspaces: () => [
      { id: 'fw-1', projectGroupId: 'group-1', name: 'Probe', folderPath: '/work/probe' }
    ],
    getProjectGroups: () => [],
    getBots: () => (options.botHome ? [{ id: 'bot-1', folderWorkspaceId: 'fw-1' }] : []),
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace: () => {
      steps.push('forget row')
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
  const store = withCatalogReads(rawStore) as unknown as RuntimeStore
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    assertNoLiveChildWorker: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => {
      steps.push('stop terminals')
    }),
    acquireFileWatcherRemoval: vi.fn(async () => {
      steps.push('hold watcher gate')
      return { finish: async () => undefined }
    }),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    isBotGroupHome: () => false
  }
  const remove = (beforeCallerStop?: BeforeCallerStop) =>
    deleteFolderWorkspaceRow(deps, 'fw-1', beforeCallerStop ? { beforeCallerStop } : {})
  return { steps, remove }
}

describe('replyBeforeCallerStop', () => {
  it('answers once every refusal passed, then stops the caller after the grace and finishes', async () => {
    vi.useFakeTimers()
    const { steps, remove } = createFolderRemoval()
    const onLateFailure = vi.fn()

    const outcome = await replyBeforeCallerStop(remove, { onLateFailure })
    steps.push('reply')

    expect(outcome).toEqual({ kind: 'accepted', fields: {} })
    // The watcher gate can refuse an overlapping delete, so it is held before the caller hears yes.
    expect(steps).toEqual(['hold watcher gate', 'reply'])
    await vi.advanceTimersByTimeAsync(CALLER_STOP_GRACE_MS)
    expect(steps).toEqual(['hold watcher gate', 'reply', 'stop terminals', 'forget row'])
    expect(onLateFailure).not.toHaveBeenCalled()
  })

  it('reports a refusal to the caller, which nothing has stopped', async () => {
    const { steps, remove } = createFolderRemoval({ botHome: true })

    await expect(replyBeforeCallerStop(remove, { onLateFailure: vi.fn() })).rejects.toThrow(
      'Cannot delete a bot home folder workspace directly'
    )
    expect(steps).toEqual([])
  })

  it('refuses to coalesce duplicate non-coalescable in-flight removals while keeping ordinary coalescing', () => {
    const inFlight = new RuntimeWorktreeRemovalInFlight()
    const first = Promise.resolve({})
    inFlight.track('scope', null, first)
    expect(() => inFlight.get('scope', 'repo-1::/wt', null)).toThrow(
      'Worktree deletion already in progress: repo-1::/wt'
    )
    inFlight.release('scope', first)

    const ordinary = Promise.resolve({})
    inFlight.track('scope', 'opts', ordinary)
    expect(inFlight.get('scope', 'repo-1::/wt', 'opts')).toBe(ordinary)
  })

  it('does not let a strict PTY-stop caller join an in-flight best-effort removal', () => {
    const inFlight = new RuntimeWorktreeRemovalInFlight()
    const bestEffort = getRuntimeWorktreeRemovalOptionsKey({ allowUnverifiedPtyStop: true })
    const strict = getRuntimeWorktreeRemovalOptionsKey({ allowUnverifiedPtyStop: false })
    inFlight.track('scope', bestEffort, Promise.resolve({}))

    expect(strict).not.toBe(bestEffort)
    expect(() => inFlight.get('scope', 'repo-1::/wt', strict)).toThrow(
      'Worktree deletion already in progress: repo-1::/wt'
    )
  })
})
