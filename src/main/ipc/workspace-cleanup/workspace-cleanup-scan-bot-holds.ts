// Pass-level bot hold evaluation for manual Review workspaces scans (local and remote hosts).
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { WorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { loadedBotGroupHomeFolderIds } from '../../bots/bot-group-runtime'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  knownHostInstallationId,
  readExistingHostInstallationId
} from '../../runtime/hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  buildBotAutomationIndex,
  buildHeldFileWorktreeIds,
  evaluateBotWorkspaceEvidence
} from '../../workspaces/cleanup/workspace-cleanup-bot-holds'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from '../../workspaces/cleanup/workspace-cleanup-bot-item-holds'
import { readBotOrchestrationSnapshotOffThread } from '../../workspaces/cleanup/workspace-cleanup-bot-orchestration'
import {
  readWorkspaceCleanupPRVerifiedAt,
  type WorkspaceCleanupPRBackfillRuntime
} from './workspace-cleanup-pr-backfill'
import { throwIfWorkspaceCleanupScanAborted } from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupBotHoldsRuntime = WorkspaceCleanupPRBackfillRuntime & {
  botItems?: OrcaRuntimeService['botItems']
  readStoreInstallationId?: OrcaRuntimeService['readStoreInstallationId']
  getExistingOrchestrationDb?: OrcaRuntimeService['getExistingOrchestrationDb']
}

function toSummaryStub(repo: Repo, candidate: WorkspaceCleanupCandidate): RuntimeWorktreePsSummary {
  const isFolder = isFolderRepo(repo)
  const branch =
    isFolder || !candidate.branch || candidate.branch === 'HEAD'
      ? ''
      : candidate.branch.startsWith('refs/heads/')
        ? candidate.branch
        : `refs/heads/${candidate.branch}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual scans supply the exact candidate fields consumed by bot-hold evaluators.
  return {
    workspaceKind: isFolder ? 'folder-workspace' : 'git',
    worktreeId: candidate.worktreeId,
    repoId: repo.id,
    hostId: normalizeExecutionHostId(candidate.executionHostId),
    path: candidate.path,
    displayName: candidate.displayName,
    branch,
    isMainWorktree: candidate.blockers.includes('main-worktree'),
    isPinned: candidate.blockers.includes('pinned'),
    isActive: false,
    isArchived: candidate.reasons.includes('archived'),
    ...(candidate.createdAt !== undefined ? { createdAt: candidate.createdAt } : {}),
    lastActivityAt: candidate.lastActivityAt,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

/** Evaluates pass-scoped bot holds ONCE across all local candidates returned by a manual scan. */
export async function applyManualScanBotHolds(args: {
  store: RuntimeStore
  runtime: WorkspaceCleanupBotHoldsRuntime
  getOrchestrationDb?: () => OrchestrationDb | null
  repos: readonly Repo[]
  prCache: PRCacheView<PRInfo>
  candidates: WorkspaceCleanupCandidate[]
  scannedAt: number
  signal?: AbortSignal
}): Promise<WorkspaceCleanupCandidate[]> {
  const { store, runtime, prCache, candidates, scannedAt, signal } = args
  const reposById = new Map(args.repos.map((repo) => [repo.id, repo]))
  const localEntries: {
    index: number
    repo: Repo
    candidate: WorkspaceCleanupCandidate
    summary: RuntimeWorktreePsSummary
  }[] = []
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!
    const repo = reposById.get(candidate.repoId)
    if (
      !repo ||
      candidate.blockers.includes('ssh-disconnected') ||
      normalizeExecutionHostId(candidate.executionHostId) !== LOCAL_EXECUTION_HOST_ID
    ) {
      continue
    }
    localEntries.push({ index, repo, candidate, summary: toSummaryStub(repo, candidate) })
  }
  if (localEntries.length === 0) {
    return candidates
  }
  throwIfWorkspaceCleanupScanAborted(signal)

  const readBots = () => [
    ...(store.getBots?.() ?? []),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: loadedBotGroupHomeFolderIds only performs a WeakMap lookup by runtime identity.
    ...loadedBotGroupHomeFolderIds(runtime as OrcaRuntimeService).map((folderWorkspaceId) => ({
      folderWorkspaceId
    }))
  ]
  const orchestrationSnapshot = await readBotOrchestrationSnapshotOffThread({
    getOrchestrationDb:
      args.getOrchestrationDb ?? (() => runtime.getExistingOrchestrationDb?.() ?? null),
    worktreeIds: localEntries.map((entry) => entry.candidate.worktreeId),
    readBots
  })
  throwIfWorkspaceCleanupScanAborted(signal)

  // Read after the await so a bot or automation created during the orchestration read is seen.
  const botHomeKeys = new Set(readBots().map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automationIndex = buildBotAutomationIndex(store)
  const ownInstallationId =
    knownHostInstallationId(getCanonicalUserDataPath()) ??
    (await runtime.readStoreInstallationId?.().catch(() => undefined)) ??
    (await readExistingHostInstallationId(getCanonicalUserDataPath()).catch(() => undefined))
  throwIfWorkspaceCleanupScanAborted(signal)

  const summaries = localEntries.map((entry) => entry.summary)
  const botItemsHolds = await readBotItemsCleanupHolds({
    ...collectWorktreeBotItemsCleanupQuery({
      store,
      prCache,
      worktrees: summaries,
      repos: reposById,
      orchestrationSnapshot
    }),
    existingStore: runtime.botItems ? () => runtime.botItems!.existingStore(false) : undefined
  })
  throwIfWorkspaceCleanupScanAborted(signal)

  const heldFileWorktreeIds = new Set<string>()
  if (botItemsHolds.status === 'ok') {
    for (const summary of summaries) {
      if (botItemsHolds.heldWorktreePaths.has(summary.path)) {
        heldFileWorktreeIds.add(summary.worktreeId)
      }
    }
    for (const id of buildHeldFileWorktreeIds(summaries, botItemsHolds.filePaths)) {
      heldFileWorktreeIds.add(id)
    }
  }

  const annotated = [...candidates]
  for (const { index, repo, candidate, summary } of localEntries) {
    const { blockers } = evaluateBotWorkspaceEvidence({
      summary,
      repo,
      store,
      input: candidate,
      prCache,
      botHomeKeys,
      automationIndex,
      orchestrationSnapshot,
      botItemsHolds,
      heldFileWorktreeIds,
      isSharedFolderMember: false,
      ownInstallationId,
      now: scannedAt,
      readPrVerifiedAt: (targetRepo, targetBranch, prNumber) =>
        readWorkspaceCleanupPRVerifiedAt({
          store,
          runtime,
          repo: targetRepo,
          branch: targetBranch,
          prNumber
        })
    })
    const effectiveBlockers =
      isFolderRepo(repo) || summary.isMainWorktree
        ? blockers.filter((blocker) => blocker !== 'open-pr')
        : blockers
    if (effectiveBlockers.length > 0) {
      annotated[index] = {
        ...candidate,
        blockers: [...new Set([...candidate.blockers, ...effectiveBlockers])]
      }
    }
  }
  return annotated
}
