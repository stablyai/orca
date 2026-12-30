import { describe, expect, it } from 'vitest'
import type { WorkspaceCleanupRunTrigger } from '#shared/workspace-cleanup/workspace-cleanup-run'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { deleteCheckedWorkspace } from './workspace-cleanup-checked-deletion'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import {
  createFolderDeletionGuards,
  mayDeleteWorkspacesOnTrigger
} from './workspace-cleanup-unattended-guard'

const ref = {
  worktreeId: 'repo-1::/tmp/checkout',
  repoId: 'repo-1',
  repoName: 'repo',
  displayName: 'checkout',
  branch: 'feature',
  path: '/tmp/checkout'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checked deletion reads only ref, repo and input.git.
const workspace = {
  ref,
  repo: { id: 'repo-1', path: '/tmp/repo', displayName: 'repo', badgeColor: '', addedAt: 0 },
  input: { git: { missingCheckout: false } }
} as unknown as WorkspaceCleanupWorkspace

async function archiveOnce(
  trigger: WorkspaceCleanupRunTrigger
): Promise<{ outcome: Awaited<ReturnType<typeof deleteCheckedWorkspace>>; archived: string[] }> {
  const archived: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checked deletion only calls these members here.
  const runtime = {
    parts: {
      bots: {},
      orchestration: { getExistingOrchestrationDb: () => null },
      workspaces: {
        workspaceLifecycle: new WorkspaceLifecycleQueue(),
        archiveManagedWorktree: async (selector: string) => {
          archived.push(selector)
          return { branch: 'feature' }
        }
      }
    }
  } as unknown as OrcaRuntimeService
  const store = partialRuntimeStore({
    getSettings: () => ({ workspaceCleanupUnattendedDeletion: false }),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
  const outcome = await deleteCheckedWorkspace({
    runtime,
    store,
    workspace,
    recheck: { action: 'archive', reason: 'merged' },
    readAutomationIndex: () => ({
      status: 'ok',
      automationsById: new Map(),
      getRun: () => undefined,
      readRun: () => ({ status: 'ok', run: undefined }),
      recurringTargetWorktreeIds: new Set()
    }),
    now: () => 0,
    mayDelete: () => mayDeleteWorkspacesOnTrigger({ settings: store.getSettings(), trigger })
  })
  return { outcome, archived }
}

describe('archive verdicts under the unattended-deletion switch', () => {
  it('holds the archive on an unattended run with the switch off', async () => {
    for (const trigger of ['startup', 'hourly', 'settings'] as const) {
      const { outcome, archived } = await archiveOnce(trigger)
      expect(archived, trigger).toEqual([])
      expect(outcome, trigger).toEqual({ outcome: 'kept', keepCause: 'unattended-deletion-off' })
    }
  })

  it('still archives on a run the person started', async () => {
    for (const trigger of ['run-now', 'cli'] as const) {
      const { outcome, archived } = await archiveOnce(trigger)
      expect(archived, trigger).toEqual([`id:${ref.worktreeId}`])
      expect(outcome, trigger).toEqual({
        outcome: 'archived',
        reason: 'merged',
        branchKept: 'feature'
      })
    }
  })
})

describe('createFolderDeletionGuards', () => {
  /** A switch the test flips between guard calls. */
  function liveSwitch(initial: boolean): { guard: () => boolean; set: (on: boolean) => void } {
    let on = initial
    return {
      guard: () => on,
      set: (next) => {
        on = next
      }
    }
  }

  it('lets the rest of a folder follow once a member is gone', () => {
    const { guardFor, memberRemoved } = createFolderDeletionGuards()
    const live = liveSwitch(true)
    expect(guardFor('folder-1', live.guard)?.()).toBe(true)
    memberRemoved('folder-1')
    live.set(false)
    expect(guardFor('folder-1', live.guard)?.()).toBe(true)
    // Another folder reads the switch afresh.
    expect(guardFor('folder-2', live.guard)?.()).toBe(false)
  })

  it('holds the whole folder when the switch goes off between the checks of its first removal', () => {
    const { guardFor } = createFolderDeletionGuards()
    const live = liveSwitch(true)
    const first = guardFor('folder-1', live.guard)
    expect(first?.()).toBe(true)
    live.set(false)
    expect(first?.()).toBe(false)
    // Turning it back on must not remove the others beside the member that was held.
    live.set(true)
    expect(guardFor('folder-1', live.guard)?.()).toBe(false)
  })

  it('re-reads the switch each time for a workspace outside a folder', () => {
    for (const key of [null, undefined, '']) {
      const { guardFor } = createFolderDeletionGuards()
      const live = liveSwitch(true)
      expect(guardFor(key, live.guard)?.(), String(key)).toBe(true)
      live.set(false)
      expect(guardFor(key, live.guard)?.(), String(key)).toBe(false)
    }
  })

  it('leaves a missing guard missing', () => {
    expect(createFolderDeletionGuards().guardFor('folder-1', undefined)).toBeUndefined()
  })
})
