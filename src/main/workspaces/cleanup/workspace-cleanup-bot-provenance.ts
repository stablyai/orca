import type { Automation } from '../../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'

const MAX_LINEAGE_DEPTH = 32
const HANDOVER_SOURCES = new Set(['bot-hand-over', 'manual-action'])

export type DedicatedBotClassification = {
  isBotWorkspace: boolean
  isBotWorker: boolean
  dedicatedBotAutomationFinished: boolean
  crossHost: boolean
  automationId?: string
}

const NOT_BOT: DedicatedBotClassification = {
  isBotWorkspace: false,
  isBotWorker: false,
  dedicatedBotAutomationFinished: false,
  crossHost: false
}

/** Reads metadata strictly for this local host so another host's same-path checkout cannot leak provenance. */
export function readLocalWorktreeMeta(
  store: RuntimeStore,
  worktreeId: string
): WorktreeMeta | undefined {
  return typeof store.getWorktreeMetaForHost === 'function'
    ? store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    : store.getWorktreeMeta(worktreeId)
}

function isHandedOverOrManuallyPlaced(
  summary: RuntimeWorktreePsSummary,
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage | undefined>>
): boolean {
  if (summary.crossStoreParent && HANDOVER_SOURCES.has(summary.crossStoreParent.capture.source)) {
    return true
  }
  const seen = new Set<string>()
  let key: string | null = worktreeWorkspaceKey(summary.worktreeId)
  while (key && !seen.has(key) && seen.size < MAX_LINEAGE_DEPTH) {
    seen.add(key)
    const edge = workspaceLineageByChildKey[key]
    if (!edge) {
      break
    }
    if (edge.capture && HANDOVER_SOURCES.has(edge.capture.source)) {
      return true
    }
    key = edge.parentWorkspaceKey ?? null
  }
  return false
}

/** Exact match for the blockers `withHostBlockers` emits (never idle shells or `done` agent PTYs). */
export function hasLiveHostWorkspaceBlocker(
  summary: RuntimeWorktreePsSummary,
  dirtyEditors: ReadonlySet<string>,
  liveAgentStates: ReadonlySet<string>,
  identityKey: string
): boolean {
  return (
    summary.isActive ||
    summary.unverifiableTerminalCount !== 0 ||
    summary.agents.some((agent) => liveAgentStates.has(agent.state)) ||
    dirtyEditors.has(identityKey)
  )
}

export function selectBotCleanupGitTargetIds(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  rulesFor: (repoId: string) => { botWorkspaces: { enabled: boolean } }
  dirtyEditors: ReadonlySet<string>
  liveAgentStates: ReadonlySet<string>
  identityKeyOf: (worktreeId: string) => string
  localFolderKeyOf: (summary: RuntimeWorktreePsSummary) => string | null
  siblingsOf: (summary: RuntimeWorktreePsSummary) => readonly string[]
  needsGitScanForBot: (
    summary: RuntimeWorktreePsSummary,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => boolean
}): Set<string> {
  const ids = new Set<string>()
  for (const summary of args.summaries) {
    if (
      args.rulesFor(summary.repoId).botWorkspaces.enabled &&
      !hasLiveHostWorkspaceBlocker(
        summary,
        args.dirtyEditors,
        args.liveAgentStates,
        args.identityKeyOf(summary.worktreeId)
      ) &&
      args.needsGitScanForBot(summary, args.localFolderKeyOf(summary), args.siblingsOf(summary))
    ) {
      ids.add(summary.worktreeId)
    }
  }
  return ids
}

/** Classifies whether a worktree is still bot-owned AND was created by a dedicated bot worker or bot automation. */
export function classifyDedicatedBotWorktree(args: {
  summary: RuntimeWorktreePsSummary
  store: RuntimeStore
  orchestration: OrchestrationBotCleanupSnapshot
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage | undefined>>
  automationsById: ReadonlyMap<string, Automation>
  automationRunsById: ReadonlyMap<string, AutomationRun>
}): DedicatedBotClassification {
  const {
    summary,
    store,
    orchestration,
    workspaceLineageByChildKey,
    automationsById,
    automationRunsById
  } = args
  // Both current bot placement (`summary.bot`) and creation provenance are required: unnesting retires auto-cleanup,
  // and handing a human worktree to a bot fails creation provenance + handover exclusion.
  if (
    !summary.bot ||
    summary.isMainWorktree ||
    summary.botHome ||
    summary.workspaceKind === 'folder-workspace' ||
    isHandedOverOrManuallyPlaced(summary, workspaceLineageByChildKey)
  ) {
    return NOT_BOT
  }
  const provenance = readLocalWorktreeMeta(store, summary.worktreeId)?.automationProvenance
  const crossHost = Boolean(
    summary.crossStoreParent ||
    orchestration.crossHostWorkerWorktrees.has(summary.worktreeId) ||
    provenance?.origin === 'client' ||
    (provenance?.kind === 'created-by-automation' &&
      (provenance.executionTargetType !== 'local' || provenance.executionTargetId !== 'local'))
  )
  if (provenance?.kind === 'created-by-automation') {
    if (provenance.origin === 'client' || crossHost) {
      return {
        isBotWorkspace: true,
        isBotWorker: false,
        dedicatedBotAutomationFinished: false,
        crossHost: true,
        automationId: provenance.automationId
      }
    }
    const automation = automationsById.get(provenance.automationId)
    if (automation?.bot !== undefined) {
      const run = automationRunsById.get(provenance.automationRunId)
      const finished = Boolean(run && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId)
      return {
        isBotWorkspace: true,
        isBotWorker: false,
        dedicatedBotAutomationFinished: finished,
        crossHost: false,
        automationId: provenance.automationId
      }
    }
  }
  const startedAt = orchestration.workerCreatedAt.get(summary.worktreeId)
  const isDedicatedCreation =
    startedAt !== undefined &&
    summary.createdAt !== undefined &&
    summary.createdAt < startedAt + 1000
  const createdByLocalBotWorker =
    isDedicatedCreation && orchestration.localBotStarterWorktrees.has(summary.worktreeId)
  const createdByRemoteBotWorker =
    crossHost && orchestration.crossHostWorkerWorktrees.has(summary.worktreeId)
  const botOwnedWorker = createdByLocalBotWorker || createdByRemoteBotWorker
  return {
    isBotWorkspace: botOwnedWorker,
    isBotWorker: botOwnedWorker,
    dedicatedBotAutomationFinished: false,
    crossHost
  }
}
