import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import { readWorkspaceSpaceAnalysisSnapshot } from '../space-analysis/workspace-space-analysis-snapshot'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupEvaluation,
  WorkspaceCleanupRuleReason
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type {
  WorkspaceCleanupRowDetails,
  WorkspaceCleanupRun,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunTrigger,
  WorkspaceCleanupWorkspaceRef
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import { keptRunOutcome, workspaceCleanupRowDetails } from './workspace-cleanup-run-summary'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { mayDeleteWorkspacesOnTrigger } from './workspace-cleanup-unattended-guard'

export type DecidedCleanupWorkspace = {
  workspace: WorkspaceCleanupWorkspace
  ref: WorkspaceCleanupWorkspaceRef & WorkspaceCleanupRowDetails & { sizeBytes?: number }
  evaluation: WorkspaceCleanupEvaluation
}

type PartitionedRemoval = DecidedCleanupWorkspace & {
  reason: WorkspaceCleanupRuleReason
  mayDelete: () => boolean
}

/** Splits a pass into report rows, removals to re-check, and the kept rows whose evidence may be reused.
 * A run nobody started keeps every would-be removal unless the person opted in. */
export function partitionDecidedWorkspaceCleanups(
  decided: readonly DecidedCleanupWorkspace[],
  store: Pick<RuntimeStore, 'getSettings'>,
  trigger: WorkspaceCleanupRunTrigger
): {
  keptRows: WorkspaceCleanupRunRow[]
  keptIds: string[]
  removals: PartitionedRemoval[]
} {
  const keptRows: WorkspaceCleanupRunRow[] = []
  const keptIds: string[] = []
  const removals: PartitionedRemoval[] = []
  // Read after evaluation, so turning the safety switch off mid-pass still holds this run.
  const mayDeleteNow = () =>
    mayDeleteWorkspacesOnTrigger({ settings: store.getSettings(), trigger })
  const mayDelete = mayDeleteNow()
  for (const { workspace, ref, evaluation } of decided) {
    if (evaluation.action === 'delete' && !mayDelete) {
      // Not a reusable keep: the next run must re-read this workspace before it may delete it.
      const { reason } = evaluation
      keptRows.push({ ...ref, outcome: 'kept', reason, keepCause: 'unattended-deletion-off' })
      continue
    }
    if (evaluation.action === 'delete') {
      // Re-read before each deletion: the switch can go off while a long batch is still running.
      removals.push({
        workspace,
        ref,
        evaluation,
        reason: evaluation.reason,
        mayDelete: mayDeleteNow
      })
      continue
    }
    keptRows.push({ ...ref, ...keptRunOutcome(evaluation) })
    // An archive verdict would remove the workspace; only a real keep may skip its next read.
    if (evaluation.action === 'keep') {
      keptIds.push(ref.worktreeId)
    }
  }
  return { keptRows, keptIds, removals }
}

/** Every owned workspace with its verdict now; an hourly run may keep a row on evidence up to a day old. */
export async function evaluateWorkspaceCleanupPass(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  historyDirectory: string
  globalRules: WorkspaceCleanupRules
  now: number
  reviewNow?: () => number
  readAutomationIndex?: () => BotAutomationIndex
  gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
  maxColdUsageLimitReads?: number
  signal?: AbortSignal
}): Promise<DecidedCleanupWorkspace[]> {
  const [workspaces, sizes] = await Promise.all([
    collectWorkspaceCleanupWorkspaces({
      store: args.store,
      runtime: args.runtime,
      globalRules: args.globalRules,
      now: args.now,
      reviewNow: args.reviewNow,
      readAutomationIndex: args.readAutomationIndex,
      gitEvidenceReuse: args.gitEvidenceReuse,
      signal: args.signal
    }),
    readWorkspaceCleanupSizes(args.historyDirectory)
  ])
  const evaluations = await decideWorkspaceCleanups(args.runtime, workspaces, args.now, {
    store: args.store,
    signal: args.signal,
    maxColdUsageLimitReads:
      args.maxColdUsageLimitReads ??
      (args.gitEvidenceReuse?.reusesEvidence === false ? Number.POSITIVE_INFINITY : undefined)
  })
  return workspaces.map((workspace, index) => {
    const sizeBytes = sizes.get(workspace.ref.worktreeId)
    return {
      workspace,
      ref: {
        ...workspace.ref,
        ...workspaceCleanupRowDetails(workspace.input),
        ...(sizeBytes !== undefined ? { sizeBytes } : {})
      },
      evaluation: evaluations[index]
    }
  })
}

// workspaceCleanupUnattendedDeletion is left out on purpose: turning it on deletes nothing
// until the next scheduled run, so the switch never removes work the moment it is flipped.
const CLEANUP_SETTINGS_KEYS = new Set([
  'workspaceCleanupPolicy',
  'deleteAgentTranscriptsWithWorkspace',
  'deleteOrcaChatsWithWorkspace'
])

/** True when a runtime client event may have turned on or changed a workspace cleanup rule. */
export function isWorkspaceCleanupRulesChangeEvent(event: RuntimeClientEvent): boolean {
  return (
    event.type === 'reposChanged' ||
    (event.type === 'settingsChanged' && event.keys.some((key) => CLEANUP_SETTINGS_KEYS.has(key)))
  )
}

/** One entry per rule on in a project this process cleans; a new entry means a rule was turned on or changed. */
export function listEnabledWorkspaceCleanupRules(store: RuntimeStore): Set<string> {
  const settings = store.getSettings()
  const enabled = new Set<string>()
  for (const repo of listWorkspaceCleanupOwnedRepos(store).values()) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo)
    for (const key of WORKSPACE_CLEANUP_RULE_KEYS) {
      if (rules[key].enabled) {
        // keepWhen decides what counts as local work, so loosening it can make a workspace removable.
        enabled.add(`${repo.id}:${key}:${JSON.stringify(rules[key])}:${rules.keepWhen}`)
      }
    }
  }
  return enabled
}

/** True when any owned project has at least one general (non-botWorkspaces) cleanup rule turned on. */
export function hasEnabledGeneralWorkspaceCleanupRules(store: RuntimeStore): boolean {
  const settings = store.getSettings()
  for (const repo of listWorkspaceCleanupOwnedRepos(store).values()) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo)
    if (hasEnabledGeneralWorkspaceCleanupRule(rules)) {
      return true
    }
  }
  return false
}

/** Suppresses empty startup/hourly receipts on hosts with only default bot cleanup and no matching work. */
export function shouldRecordWorkspaceCleanupRun(
  store: RuntimeStore,
  run: WorkspaceCleanupRun
): boolean {
  const isScheduled = run.trigger === 'startup' || run.trigger === 'hourly'
  const onlyUnmatched =
    run.counts.removed === 0 &&
    run.counts.archived === 0 &&
    run.counts.failed === 0 &&
    // A removal the safety switch held is no receipt either: on a bot-only host it would
    // record every hourly run. Hosts with a general rule on still record each run, as before.
    run.rows.every(
      (row) =>
        row.outcome === 'kept' &&
        (row.reason === undefined || row.keepCause === 'unattended-deletion-off')
    )
  return (
    !isScheduled ||
    run.error !== undefined ||
    run.chatHistory !== undefined ||
    !onlyUnmatched ||
    hasEnabledGeneralWorkspaceCleanupRules(store)
  )
}

export async function readWorkspaceCleanupSizes(
  historyDirectory: string
): Promise<Map<string, number>> {
  const analysis = await readWorkspaceSpaceAnalysisSnapshot(historyDirectory)
  const sizes = new Map<string, number>()
  for (const row of analysis?.worktrees ?? []) {
    if (row.status === 'ok') {
      sizes.set(row.worktreeId, row.sizeBytes)
    }
  }
  return sizes
}

/** True when any newly enabled cleanup rule or chat-history part was not in the previous set. */
export function hasNewCleanupEntry(
  next: ReadonlySet<string>,
  previous: ReadonlySet<string>
): boolean {
  for (const entry of next) {
    if (!previous.has(entry)) {
      return true
    }
  }
  return false
}
