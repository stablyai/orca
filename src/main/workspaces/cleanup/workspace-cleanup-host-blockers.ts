import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  getPersistedWorkspaceCleanupActivityAt,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupReason
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Repo } from '../../../shared/repository/repo-types'
import { shortWorkspaceCleanupBranchName } from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { listClientUnsavedEditorWorktreeIds } from './workspace-cleanup-client-unsaved-editors'

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const count = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex++
        results[idx] = await worker(items[idx]!, idx)
      }
    })
  )
  return results
}

export function buildWorkspaceCleanupRef(
  summary: RuntimeWorktreePsSummary,
  repo: Repo,
  executionHostId?: ExecutionHostId
): WorkspaceCleanupWorkspaceRef {
  return {
    worktreeId: summary.worktreeId,
    ...(executionHostId ? { executionHostId } : {}),
    repoId: repo.id,
    repoName: repo.displayName,
    displayName: summary.displayName,
    branch: shortWorkspaceCleanupBranchName(summary.branch),
    path: summary.path
  }
}

export function summaryActivityAt(summary: RuntimeWorktreePsSummary): number {
  return getPersistedWorkspaceCleanupActivityAt({
    lastActivityAt: summary.lastActivityAt ?? 0,
    createdAt: summary.createdAt
  })
}

export function inputWithoutGit(
  summary: RuntimeWorktreePsSummary
): WorkspaceCleanupEvaluationInput {
  const blockers: WorkspaceCleanupBlocker[] = []
  if (summary.isMainWorktree) {
    blockers.push('main-worktree')
  }
  if (summary.isPinned) {
    blockers.push('pinned')
  }
  return {
    reasons: [],
    blockers,
    lastActivityAt: summaryActivityAt(summary),
    git: { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null }
  }
}

/** Every connected window, this host's own included, reports its unsaved buffers; the session adds drafts no window holds open. */
export function dirtyEditorWorktreeIds(
  store: RuntimeStore,
  runtime: OrcaRuntimeService
): Set<string> {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const ids = new Set([...listClientUnsavedEditorWorktreeIds(runtime)].map(worktreeIdentityKey))
  for (const [worktreeId, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (files.some((file) => file.dirtyDraftContent !== undefined)) {
      ids.add(worktreeIdentityKey(worktreeId))
    }
  }
  return ids
}

export function withHostBlockers(
  input: WorkspaceCleanupEvaluationInput,
  summary: RuntimeWorktreePsSummary,
  agentLive: boolean,
  dirtyEditor: boolean
): WorkspaceCleanupEvaluationInput {
  const blockers = [...input.blockers]
  if (agentLive) {
    blockers.push('live-agent')
  }
  // The workspace a window or phone has open; removing it would pull it out from under the user.
  if (summary.isActive) {
    blockers.push('active-workspace')
  }
  // Old hosts omit the count; current ones send zero, so absence is unknown liveness.
  if (summary.unverifiableTerminalCount !== 0) {
    blockers.push('terminal-liveness-unknown')
  }
  if (dirtyEditor) {
    blockers.push('dirty-editor-buffer')
  }
  return { ...input, blockers }
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Git evidence costs a status and merge proof per checkout; skip it where no enabled rule can fire. */
export function needsGitEvidence(
  summary: RuntimeWorktreePsSummary,
  rules: WorkspaceCleanupRules,
  now: number,
  canBotReachGit: boolean
): boolean {
  if (summary.isMainWorktree || summary.isPinned) {
    return false
  }
  if (rules.botWorkspaces.enabled && canBotReachGit) {
    return true
  }
  if (
    rules.merged.enabled ||
    rules.unchanged.enabled ||
    rules.automationRuns.enabled ||
    rules.orchestrationWorkers.enabled
  ) {
    return true
  }
  return (
    rules.inactive.enabled && now - summaryActivityAt(summary) >= rules.inactive.afterDays * DAY_MS
  )
}

export function mergeWorkspaceCleanupBotEvidence(
  baseInput: WorkspaceCleanupEvaluationInput,
  bot: {
    isBotWorkspace: boolean
    reasons: WorkspaceCleanupReason[]
    blockers: WorkspaceCleanupBlocker[]
  }
): WorkspaceCleanupEvaluationInput {
  return {
    ...baseInput,
    isBotWorkspace: bot.isBotWorkspace,
    reasons:
      bot.reasons.length > 0
        ? [...new Set([...baseInput.reasons, ...bot.reasons])]
        : baseInput.reasons,
    blockers:
      bot.blockers.length > 0
        ? [...new Set([...baseInput.blockers, ...bot.blockers])]
        : baseInput.blockers
  }
}
