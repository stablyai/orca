import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { normalizeWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
  type WorkspaceCleanupApplyResult,
  type WorkspaceCleanupRun,
  type WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { resolveWorkspaceCleanupPreviewInput } from './workspace-cleanup-enabled-rules'
import { reusesEvidence } from './workspace-cleanup-run-schedule'

export type WorkspaceCleanupScopedSelection = {
  ids: ReadonlySet<string>
  expectedBranches?: Readonly<Record<string, string>>
}

export type WorkspaceCleanupRuleApplyInput = {
  rules: unknown
  expectedRules: unknown
  worktreeIds: readonly string[]
  expectedBranches?: Readonly<Record<string, string>>
  timeoutMs: number
}

function matchesExpectedBranch(
  ref: { worktreeId: string; branch: string },
  expectedBranches?: Readonly<Record<string, string>>
): boolean {
  return (
    !expectedBranches ||
    !(ref.worktreeId in expectedBranches) ||
    ref.branch === expectedBranches[ref.worktreeId]
  )
}

export function filterScopedCleanupDecided<
  T extends {
    workspace: { localFolderKey: string | null; folderSiblings: readonly string[] }
    ref: { worktreeId: string; branch: string }
  }
>(decided: readonly T[], only: WorkspaceCleanupScopedSelection): T[] {
  // Never split a folder workspace: if any folder sibling wasn't confirmed or changed branch, hold the folder.
  const folderMembers = new Map<string, T[]>()
  for (const item of decided) {
    if (item.workspace.localFolderKey) {
      const list = folderMembers.get(item.workspace.localFolderKey)
      if (list) {
        list.push(item)
      } else {
        folderMembers.set(item.workspace.localFolderKey, [item])
      }
    }
  }
  const incompleteFolders = new Set<string>()
  for (const [folderKey, members] of folderMembers) {
    const expectedCount = Math.max(1, members[0]?.workspace.folderSiblings.length ?? 0)
    if (
      members.length !== expectedCount ||
      members.some(
        ({ ref }) =>
          !only.ids.has(ref.worktreeId) || !matchesExpectedBranch(ref, only.expectedBranches)
      )
    ) {
      incompleteFolders.add(folderKey)
    }
  }
  return decided.filter(({ workspace, ref }) => {
    if (!only.ids.has(ref.worktreeId)) {
      return false
    }
    if (workspace.localFolderKey && incompleteFolders.has(workspace.localFolderKey)) {
      return false
    }
    return matchesExpectedBranch(ref, only.expectedBranches)
  })
}

export class WorkspaceCleanupRunGate {
  current: Promise<WorkspaceCleanupRun> | null = null
  pending: Promise<WorkspaceCleanupApplyResult> | null = null
  reportedRunning = false
  private currentTrigger: WorkspaceCleanupRunTrigger | null = null

  constructor(
    private readonly store: RuntimeStore,
    private readonly signal: AbortSignal
  ) {}

  /** Manual runs wait for scheduled passes, or join a manual run already in flight. */
  async runNow(
    trigger: 'run-now' | 'cli',
    execute: () => Promise<WorkspaceCleanupRun>
  ): Promise<WorkspaceCleanupRun> {
    while (
      this.pending ||
      (this.current &&
        this.currentTrigger &&
        (reusesEvidence(this.currentTrigger) || this.currentTrigger === 'work-settled'))
    ) {
      await (this.pending ?? this.current)?.catch(() => undefined)
    }
    return this.current ?? this.track(execute(), trigger)
  }

  runWorkSettled(execute: () => Promise<WorkspaceCleanupRun>): Promise<WorkspaceCleanupRun | null> {
    return this.whenIdle(() => (this.signal.aborted ? null : this.track(execute(), 'work-settled')))
  }

  async whenIdle<T>(start: () => T | Promise<T>): Promise<T> {
    // A competing waiter can claim the gate at any await. Recheck, then start synchronously.
    while (this.pending || this.current) {
      await (this.pending ?? this.current)?.catch(() => undefined)
    }
    return start()
  }

  track(
    run: Promise<WorkspaceCleanupRun>,
    trigger: WorkspaceCleanupRunTrigger
  ): Promise<WorkspaceCleanupRun> {
    this.current = run
    this.currentTrigger = trigger
    this.reportedRunning = false
    const clearCurrent = (): void => {
      if (this.current === run) {
        this.current = null
        this.reportedRunning = false
      }
    }
    void run.then(clearCurrent, clearCurrent)
    return run
  }

  async apply(
    {
      rules,
      expectedRules,
      worktreeIds,
      expectedBranches,
      timeoutMs
    }: WorkspaceCleanupRuleApplyInput,
    runSelected: (selection: WorkspaceCleanupScopedSelection) => Promise<WorkspaceCleanupRun>
  ): Promise<WorkspaceCleanupApplyResult> {
    const expiresAt =
      performance.now() + Math.min(Math.max(timeoutMs, 0), WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS)
    let pending = this.pending ?? this.current
    while (pending && performance.now() < expiresAt) {
      await withTimeout<unknown>(pending, Math.max(0, expiresAt - performance.now()), null)
      pending = this.pending ?? this.current
    }
    if (this.signal.aborted || performance.now() >= expiresAt) {
      return { status: 'not-saved' }
    }
    // Hold the runner across the durable write and the scoped pass it enables.
    const apply = this.persistAndRunRules(
      { rules, expectedRules, worktreeIds, expectedBranches, expiresAt },
      runSelected
    )
    this.pending = apply
    try {
      return await apply
    } finally {
      this.pending = null
    }
  }

  private async persistAndRunRules(
    {
      rules,
      expectedRules,
      worktreeIds,
      expectedBranches,
      expiresAt
    }: Omit<WorkspaceCleanupRuleApplyInput, 'timeoutMs'> & { expiresAt: number },
    runSelected: (selection: WorkspaceCleanupScopedSelection) => Promise<WorkspaceCleanupRun>
  ): Promise<WorkspaceCleanupApplyResult> {
    if (!this.store.updateSettingsAndFlush) {
      return { status: 'not-saved' }
    }
    const expected = JSON.stringify(normalizeWorkspaceCleanupRules(expectedRules))
    const { rules: next } = resolveWorkspaceCleanupPreviewInput(this.store, rules)
    let admitted = false
    try {
      await this.store.updateSettingsAndFlush(
        { workspaceCleanupPolicy: next },
        {
          notifyListeners: true,
          shouldUpdate: (current) => {
            admitted =
              !this.signal.aborted &&
              performance.now() < expiresAt &&
              JSON.stringify(normalizeWorkspaceCleanupRules(current.workspaceCleanupPolicy)) ===
                expected
            return admitted
          }
        }
      )
    } catch (error) {
      if (
        profileStateWriterFailureOutcome(error) === 'indeterminate' ||
        (admitted &&
          JSON.stringify(
            normalizeWorkspaceCleanupRules(this.store.getSettings().workspaceCleanupPolicy)
          ) !== expected)
      ) {
        throw error
      }
      return { status: 'not-saved' }
    }
    if (!admitted || worktreeIds.length === 0) {
      return admitted
        ? { status: 'done', deleted: 0, freedBytes: 0, kept: 0 }
        : { status: 'not-saved' }
    }
    const selected = new Set(worktreeIds)
    const run = await this.track(runSelected({ ids: selected, expectedBranches }), 'settings')
    const deleted = run.counts.removed + run.counts.archived
    return {
      status: 'done',
      deleted,
      freedBytes: run.freedBytes,
      kept: selected.size - deleted,
      error: run.error ?? (run.counts.failed > 0 ? 'Workspace removal failed.' : undefined)
    }
  }
}
