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
  WorkspaceCleanupWorkspaceRef
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import {
  decideWorkspaceCleanups,
  removeWorkspacesForCleanup
} from './workspace-cleanup-removal-step'
import { measureRemovalSizes } from './workspace-cleanup-removal-sizes'
import { runWithGitCause } from '../../observability/git-operation-cause'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
import { keptRunOutcome, workspaceCleanupRowDetails } from './workspace-cleanup-run-summary'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'

export type DecidedCleanupWorkspace = {
  workspace: WorkspaceCleanupWorkspace
  ref: WorkspaceCleanupWorkspaceRef & WorkspaceCleanupRowDetails & { sizeBytes?: number }
  evaluation: WorkspaceCleanupEvaluation
}

/** Splits a pass into report rows, removals to re-check, and the kept rows whose evidence may be reused. */
export function partitionDecidedWorkspaceCleanups(decided: readonly DecidedCleanupWorkspace[]): {
  keptRows: WorkspaceCleanupRunRow[]
  keptIds: string[]
  removals: (DecidedCleanupWorkspace & { reason: WorkspaceCleanupRuleReason })[]
} {
  const keptRows: WorkspaceCleanupRunRow[] = []
  const keptIds: string[] = []
  const removals: (DecidedCleanupWorkspace & { reason: WorkspaceCleanupRuleReason })[] = []
  for (const { workspace, ref, evaluation } of decided) {
    if (evaluation.action === 'delete') {
      removals.push({ workspace, ref, evaluation, reason: evaluation.reason })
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
    run.rows.every((row) => row.outcome === 'kept' && row.reason === undefined)
  return (
    !isScheduled ||
    run.error !== undefined ||
    run.chatHistory !== undefined ||
    run.retainedChatHistory !== undefined ||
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

export const RUNNER_GIT_CAUSE = {
  family: 'cleanup',
  reason: 'cleanup-runner',
  cache: 'uncached'
} as const

export async function runWorkspaceCleanupRules(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  globalRules: () => WorkspaceCleanupRules
  beginEvidencePass: () => WorkspaceCleanupGitEvidencePass
  decide: (
    readAutomationIndex: () => BotAutomationIndex,
    evidencePass: WorkspaceCleanupGitEvidencePass
  ) => Promise<DecidedCleanupWorkspace[]>
  signal: AbortSignal
}): Promise<{ rows: WorkspaceCleanupRunRow[]; error?: string }> {
  const { runtime, store, globalRules, evidencePass, signal } = args
  const rows: WorkspaceCleanupRunRow[] = []
  const automationIndex = createPassBotAutomationIndex(store, runtime)
  try {
    const evidencePass = args.beginEvidencePass()
    const decided = await args.decide(automationIndex.read, evidencePass)
    const { keptRows, keptIds, removals } = partitionDecidedWorkspaceCleanups(decided)
    rows.push(...keptRows)
    evidencePass.commit(keptIds)
    await measureRemovalSizes(removals, signal)
    // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
    removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
    const results = await runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
      removeWorkspacesForCleanup({
        runtime,
        store,
        globalRules,
        removals,
        now: () => Date.now(),
        readAutomationIndex: automationIndex.read,
        signal
      })
    )
    for (const { ref, reason, outcome } of results) {
      rows.push({ ...ref, reason, ...outcome })
    }
    return { rows }
  } catch (cause) {
    return { rows, error: errorMessage(cause) }
  } finally {
    automationIndex.dispose()
  }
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
