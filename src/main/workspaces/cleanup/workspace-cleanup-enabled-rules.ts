import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isHostOwnedWorkspaceSpaceRow } from '../../../shared/workspace-disk-space/workspace-space-host-scope'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { readWorkspaceSpaceAnalysisSnapshots } from '../space-analysis/workspace-space-analysis-snapshot'
import {
  getDefaultWorkspaceCleanupRules,
  hasEnabledGeneralWorkspaceCleanupRule,
  mergeWorkspaceCleanupRulesInput,
  normalizeRepoWorkspaceCleanupPolicy,
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS,
  type WorkspaceCleanupRepoOverride,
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
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import {
  isNotableWorkspaceCleanupKeptRow,
  keptRunOutcome,
  workspaceCleanupRowDetails
} from './workspace-cleanup-run-summary'
import {
  appendWorkspaceCleanupRun,
  readWorkspaceCleanupRunHistory
} from './workspace-cleanup-run-history'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'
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
  repoOverride?: WorkspaceCleanupRepoOverride
  now: number
  reviewNow?: () => number
  readAutomationIndex?: () => BotAutomationIndex
  gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
  onlyWorktreeIds?: ReadonlySet<string>
  maxColdUsageLimitReads?: number
  signal?: AbortSignal
}): Promise<DecidedCleanupWorkspace[]> {
  const [workspaces, sizes] = await Promise.all([
    collectWorkspaceCleanupWorkspaces({
      store: args.store,
      runtime: args.runtime,
      globalRules: args.globalRules,
      repoOverride: args.repoOverride,
      onlyWorktreeIds: args.onlyWorktreeIds,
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
    const executionHostId = workspace.ref.executionHostId ?? getRepoExecutionHostId(workspace.repo)
    const sizeBytes = sizes.get(
      composeWorktreeHostIdentity(executionHostId, workspace.ref.worktreeId)
    )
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

function isKeptOnlyWorkspaceCleanupRun(run: WorkspaceCleanupRun): boolean {
  return (
    run.error === undefined &&
    run.chatHistory === undefined &&
    run.counts.removed === 0 &&
    run.counts.archived === 0 &&
    run.counts.failed === 0
  )
}

function notableKeptReceiptKey(rows: readonly WorkspaceCleanupRunRow[]): string {
  return rows
    .filter(isNotableWorkspaceCleanupKeptRow)
    .map(
      (row) =>
        `${row.executionHostId ?? ''}\0${row.worktreeId}\0${row.reason ?? ''}\0${row.keepCause ?? ''}\0${row.keptOnRecheck ? '1' : '0'}`
    )
    .sort()
    .join('\n')
}

/** Persists notable runs using the complete uncapped notable set for dedup and resetting on clear passes. */
export function createWorkspaceCleanupRunRecorder(
  store: RuntimeStore,
  historyDirectory: string
): (run: WorkspaceCleanupRun, allRows?: readonly WorkspaceCleanupRunRow[]) => Promise<boolean> {
  let lastNotableKey: string | null | undefined
  return async (run, allRows) => {
    const completeRows = allRows ?? run.rows
    const isScheduled =
      run.trigger === 'startup' || run.trigger === 'hourly' || run.trigger === 'work-settled'
    const keptOnly = isKeptOnlyWorkspaceCleanupRun(run)
    const key = keptOnly ? notableKeptReceiptKey(completeRows) : ''
    if (isScheduled && keptOnly && !hasEnabledGeneralWorkspaceCleanupRules(store)) {
      if (key.length === 0) {
        // A clear pass resets the dedup cache so a hold that returns later records fresh.
        lastNotableKey = null
        return false
      }
      if (lastNotableKey === undefined) {
        const history = await readWorkspaceCleanupRunHistory(historyDirectory).catch(() => [])
        const prev = history[0]
        lastNotableKey =
          prev && isKeptOnlyWorkspaceCleanupRun(prev) ? notableKeptReceiptKey(prev.rows) : null
      }
      if (lastNotableKey === key) {
        return false
      }
    }
    try {
      await appendWorkspaceCleanupRun(historyDirectory, run)
      lastNotableKey = keptOnly && key.length > 0 ? key : null
    } catch (error) {
      console.error('[workspace-cleanup] Could not save the run report', error)
    }
    return true
  }
}

export async function readWorkspaceCleanupSizes(
  historyDirectory: string
): Promise<Map<string, number>> {
  const { full, hostOwned } = await readWorkspaceSpaceAnalysisSnapshots(historyDirectory)
  const sizes = new Map<string, number>()
  const useNewerHostOwned = hostOwned !== null && (!full || hostOwned.scannedAt >= full.scannedAt)
  for (const row of full?.worktrees ?? []) {
    if (useNewerHostOwned && isHostOwnedWorkspaceSpaceRow(row)) {
      continue
    }
    if (row.status === 'ok') {
      const hostId = row.executionHostId ?? (row.isRemote ? undefined : LOCAL_EXECUTION_HOST_ID)
      sizes.set(composeWorktreeHostIdentity(hostId, row.worktreeId), row.sizeBytes)
    }
  }
  if (useNewerHostOwned) {
    for (const row of hostOwned.worktrees) {
      if (row.status === 'ok') {
        const hostId = row.executionHostId ?? LOCAL_EXECUTION_HOST_ID
        sizes.set(composeWorktreeHostIdentity(hostId, row.worktreeId), row.sizeBytes)
      }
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

export function resolveWorkspaceCleanupPreviewInput(
  store: RuntimeStore,
  rules?: unknown,
  override?: { repoId: string; policy: unknown }
): { rules: WorkspaceCleanupRules; repoOverride?: WorkspaceCleanupRepoOverride } {
  const base = store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  const effective = rules !== undefined ? mergeWorkspaceCleanupRulesInput(base, rules) : base
  if (!override) {
    return { rules: effective }
  }
  const existing = listWorkspaceCleanupOwnedRepos(store).get(
    override.repoId
  )?.workspaceCleanupPolicy
  const policy =
    override.policy === null
      ? null
      : (normalizeRepoWorkspaceCleanupPolicy(override.policy, existing, effective) ?? null)
  return { rules: effective, repoOverride: { repoId: override.repoId, policy } }
}
