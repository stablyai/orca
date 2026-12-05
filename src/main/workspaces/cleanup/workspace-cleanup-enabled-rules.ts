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
import { appendWorkspaceCleanupRun } from './workspace-cleanup-run-history'
import { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import { keptRunOutcome, workspaceCleanupRowDetails } from './workspace-cleanup-run-summary'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { readRepoYamlCleanupsAsync } from './workspace-cleanup-bot-evidence-collection'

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
    signal: args.signal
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
export async function listEnabledWorkspaceCleanupRules(
  store: RuntimeStore,
  options?: { signal?: AbortSignal }
): Promise<Set<string>> {
  const settings = store.getSettings()
  const repos = [...listWorkspaceCleanupOwnedRepos(store).values()]
  const yamlCleanups = await readRepoYamlCleanupsAsync(repos, options)
  const enabled = new Set<string>()
  for (const repo of repos) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo, yamlCleanups.get(repo.id))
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
export async function hasEnabledGeneralWorkspaceCleanupRules(
  store: RuntimeStore
): Promise<boolean> {
  const settings = store.getSettings()
  const repos = [...listWorkspaceCleanupOwnedRepos(store).values()]
  const yamlCleanups = await readRepoYamlCleanupsAsync(repos)
  for (const repo of repos) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo, yamlCleanups.get(repo.id))
    if (hasEnabledGeneralWorkspaceCleanupRule(rules)) {
      return true
    }
  }
  return false
}

/** Suppresses empty startup/hourly receipts on hosts with only default bot cleanup and no matching work. */
export async function shouldRecordWorkspaceCleanupRun(
  store: RuntimeStore,
  run: WorkspaceCleanupRun
): Promise<boolean> {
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
    !onlyUnmatched ||
    hasEnabledGeneralWorkspaceCleanupRules(store)
  )
}

/** Persists a run receipt when needed and returns whether the run was recorded. */
export async function persistWorkspaceCleanupRunIfNeeded(
  store: RuntimeStore,
  historyDirectory: string,
  run: WorkspaceCleanupRun
): Promise<boolean> {
  const persist = await shouldRecordWorkspaceCleanupRun(store, run)
  if (persist) {
    try {
      await appendWorkspaceCleanupRun(historyDirectory, run)
    } catch (error) {
      console.error('[workspace-cleanup] Could not save the run report', error)
    }
  }
  return persist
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

export async function refreshCleanupEnabledState(
  store: RuntimeStore,
  previousRules: ReadonlySet<string>,
  nextChatParts: ReadonlySet<string>,
  previousChatParts: ReadonlySet<string>,
  options?: { signal?: AbortSignal }
): Promise<{ nextRules: Set<string>; hasNewEntry: boolean }> {
  const nextRules = await listEnabledWorkspaceCleanupRules(store, options)
  return {
    nextRules,
    hasNewEntry:
      hasNewCleanupEntry(nextRules, previousRules) ||
      hasNewCleanupEntry(nextChatParts, previousChatParts)
  }
}
