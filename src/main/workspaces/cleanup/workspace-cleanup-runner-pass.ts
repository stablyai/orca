import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { errorMessage } from '../../../shared/errors/error-message'
import { runWithGitCause } from '../../observability/git-operation-cause'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { WorkspaceCleanupScanCancelledError } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { createPassBotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import {
  evaluateWorkspaceCleanupPass,
  partitionDecidedWorkspaceCleanups
} from './workspace-cleanup-enabled-rules'
import { measureRemovalSizes } from './workspace-cleanup-removal-sizes'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import {
  filterScopedCleanupDecided,
  type WorkspaceCleanupScopedSelection
} from './workspace-cleanup-run-gate'

const RUNNER_GIT_CAUSE = { family: 'cleanup', reason: 'cleanup-runner', cache: 'uncached' } as const

export async function runWorkspaceCleanupRemovalPass(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  historyDirectory: string
  globalRules: () => WorkspaceCleanupRules
  startedAt: number
  hasEnabledRules: boolean
  only?: WorkspaceCleanupScopedSelection
  beginPass: () => Promise<WorkspaceCleanupGitEvidencePass | undefined>
  signal: AbortSignal
}): Promise<{ rows: WorkspaceCleanupRunRow[]; error?: string }> {
  const rows: WorkspaceCleanupRunRow[] = []
  let error: string | undefined
  const passAutomationIndex = createPassBotAutomationIndex(args.store, args.runtime)
  try {
    const pass = args.only ? undefined : await args.beginPass()
    const decided =
      args.only || args.hasEnabledRules
        ? await runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
            evaluateWorkspaceCleanupPass({
              store: args.store,
              runtime: args.runtime,
              historyDirectory: args.historyDirectory,
              globalRules: args.globalRules(),
              now: args.startedAt,
              reviewNow: () => Date.now(),
              readAutomationIndex: passAutomationIndex.read,
              gitEvidenceReuse: pass,
              onlyWorktreeIds: args.only?.ids,
              signal: args.signal
            })
          )
        : []
    const { keptRows, keptIds, removals } = partitionDecidedWorkspaceCleanups(
      args.only ? filterScopedCleanupDecided(decided, args.only) : decided
    )
    rows.push(...keptRows)
    pass?.commit(keptIds)
    await measureRemovalSizes(removals, args.signal)
    // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
    removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
    const removalResults = await runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
      removeWorkspacesForCleanup({
        runtime: args.runtime,
        store: args.store,
        globalRules: args.globalRules,
        removals,
        now: () => Date.now(),
        readAutomationIndex: passAutomationIndex.read,
        expectedBranches: args.only?.expectedBranches,
        signal: args.signal
      })
    )
    for (const { ref, reason, outcome } of removalResults) {
      rows.push({ ...ref, reason, ...outcome })
    }
  } catch (cause) {
    if (!(cause instanceof WorkspaceCleanupScanCancelledError && args.signal.aborted)) {
      error = errorMessage(cause)
    }
  } finally {
    passAutomationIndex.dispose()
  }
  return { rows, error }
}
