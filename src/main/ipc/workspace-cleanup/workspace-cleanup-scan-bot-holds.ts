// Pass-level bot hold snapshot for manual Review workspaces scans (local and remote hosts).
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { WorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CrossStoreWorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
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
  evaluateBotWorkspaceEvidence,
  type BotAutomationIndex
} from '../../workspaces/cleanup/workspace-cleanup-bot-holds'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from '../../workspaces/cleanup/workspace-cleanup-bot-item-holds'
import { readBotOrchestrationSnapshotOffThread } from '../../workspaces/cleanup/workspace-cleanup-bot-orchestration'
import {
  collectWorktreePrItemRefs,
  toWorktreeReviewView
} from '../../workspaces/cleanup/workspace-cleanup-bot-review-holds'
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

export type ManualScanBotHoldsSnapshot = {
  automationIndex: BotAutomationIndex
  annotateCandidate: (
    repo: Repo,
    candidate: WorkspaceCleanupCandidate
  ) => Promise<WorkspaceCleanupCandidate>
}

type SummaryStubSource = Pick<
  WorkspaceCleanupCandidate,
  'worktreeId' | 'path' | 'displayName' | 'branch' | 'lastActivityAt'
> & { isMainWorktree: boolean; isPinned: boolean; isArchived: boolean; createdAt?: number }

function toSummaryStub(
  repo: Repo,
  src: SummaryStubSource,
  crossStoreLineage: Readonly<Record<string, CrossStoreWorkspaceLineage>>
): RuntimeWorktreePsSummary {
  const isFolder = isFolderRepo(repo)
  const branch =
    isFolder || !src.branch || src.branch === 'HEAD'
      ? ''
      : src.branch.startsWith('refs/heads/')
        ? src.branch
        : `refs/heads/${src.branch}`
  const crossStoreParent = crossStoreLineage[worktreeWorkspaceKey(src.worktreeId)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual scans supply the exact worktree fields consumed by bot-hold evaluators.
  return {
    ...src,
    workspaceKind: isFolder ? 'folder-workspace' : 'git',
    repoId: repo.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    branch,
    isActive: false,
    ...(crossStoreParent ? { crossStoreParent } : {}),
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

/** Collects one pass-scoped bot hold snapshot before any manual-scan candidate streams to the UI. */
export async function collectManualScanBotHoldsSnapshot(args: {
  store: RuntimeStore
  runtime: WorkspaceCleanupBotHoldsRuntime
  getOrchestrationDb?: () => OrchestrationDb | null
  prCache: PRCacheView<PRInfo>
  entries: readonly { repo: Repo; worktree: Worktree }[]
  scannedAt: number
  signal?: AbortSignal
}): Promise<ManualScanBotHoldsSnapshot | null> {
  const { store, runtime, prCache, scannedAt, signal } = args
  const localReposById = new Map<string, Repo>()
  const localEntries = args.entries.filter(({ repo }) => {
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    localReposById.set(repo.id, repo)
    return true
  })
  if (localEntries.length === 0) {
    return null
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
    worktreeIds: localEntries.map(({ worktree }) => worktree.id),
    readBots,
    signal
  })
  throwIfWorkspaceCleanupScanAborted(signal)

  const botHomeKeys = new Set(readBots().map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automationIndex = buildBotAutomationIndex(store)
  const crossStoreLineage = store.getAllCrossStoreWorkspaceLineage?.() ?? {}
  const ownInstallationId =
    knownHostInstallationId(getCanonicalUserDataPath()) ??
    (await runtime.readStoreInstallationId?.().catch(() => undefined)) ??
    (await readExistingHostInstallationId(getCanonicalUserDataPath()).catch(() => undefined))
  throwIfWorkspaceCleanupScanAborted(signal)

  const summaries = localEntries.map(({ repo, worktree }) =>
    toSummaryStub(
      repo,
      { ...worktree, worktreeId: worktree.id, displayName: worktree.displayName ?? '' },
      crossStoreLineage
    )
  )
  const initialQuery = collectWorktreeBotItemsCleanupQuery({
    store,
    prCache,
    worktrees: summaries,
    repos: localReposById,
    orchestrationSnapshot
  })
  const queriedPrsLower = new Set(initialQuery.prs.map((pr) => pr.toLowerCase()))
  const existingStore = runtime.botItems ? () => runtime.botItems!.existingStore(false) : undefined
  const botItemsHolds = await readBotItemsCleanupHolds({ ...initialQuery, existingStore })
  throwIfWorkspaceCleanupScanAborted(signal)
  const heldPrsLower = new Set(botItemsHolds.status === 'ok' ? botItemsHolds.prsLower : [])
  const inFlightByPrLower = new Map<string, Promise<void>>()
  const unverifiedPrsLower = new Set<string>()
  const sharedHolds =
    botItemsHolds.status === 'ok' ? { ...botItemsHolds, prsLower: heldPrsLower } : botItemsHolds
  const heldFileWorktreeIds = new Set<string>(
    botItemsHolds.status === 'ok'
      ? [
          ...summaries
            .filter((s) => botItemsHolds.heldWorktreePaths.has(s.path))
            .map((s) => s.worktreeId),
          ...buildHeldFileWorktreeIds(summaries, botItemsHolds.filePaths)
        ]
      : []
  )
  const readPrVerifiedAt = (
    targetRepo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
    branch: string,
    prNumber: number
  ) => readWorkspaceCleanupPRVerifiedAt({ store, runtime, repo: targetRepo, branch, prNumber })

  return {
    automationIndex,
    annotateCandidate: async (repo, candidate) => {
      if (
        candidate.blockers.includes('ssh-disconnected') ||
        normalizeExecutionHostId(candidate.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
        !localReposById.has(repo.id)
      ) {
        return candidate
      }
      const summary = toSummaryStub(
        repo,
        {
          ...candidate,
          isMainWorktree: candidate.blockers.includes('main-worktree'),
          isPinned: candidate.blockers.includes('pinned'),
          isArchived: candidate.reasons.includes('archived')
        },
        crossStoreLineage
      )
      // Revalidate bot-item PR holds only if live Git revealed a PR ref absent from the up-front discovery snapshot.
      let effectiveHolds = sharedHolds
      if (effectiveHolds.status === 'ok') {
        const meta =
          store.peekWorktreeMetaForHost?.(summary.worktreeId, LOCAL_EXECUTION_HOST_ID) ??
          store.getWorktreeMeta(summary.worktreeId)
        const livePrs = collectWorktreePrItemRefs(
          toWorktreeReviewView(summary.branch, meta),
          repo,
          prCache
        )
        const pending = new Set<Promise<void>>()
        const missing = new Map<string, string>()
        for (const ref of livePrs) {
          const lower = ref.toLowerCase()
          if (queriedPrsLower.has(lower) || unverifiedPrsLower.has(lower)) {
            continue
          }
          const inFlight = inFlightByPrLower.get(lower)
          if (inFlight) {
            pending.add(inFlight)
          } else if (!missing.has(lower)) {
            missing.set(lower, ref)
          }
        }
        if (missing.size > 0) {
          throwIfWorkspaceCleanupScanAborted(signal)
          const keys = [...missing.keys()]
          const flight = readBotItemsCleanupHolds({
            existingStore,
            dispatches: [],
            prs: [...missing.values()],
            automations: []
          })
            .then((delta) => {
              const target = delta.status === 'unverified' ? unverifiedPrsLower : queriedPrsLower
              keys.forEach((ref) => target.add(ref))
              if (delta.status === 'ok') {
                delta.prsLower.forEach((ref) => heldPrsLower.add(ref))
              }
            })
            .finally(() => keys.forEach((ref) => inFlightByPrLower.delete(ref)))
          keys.forEach((ref) => inFlightByPrLower.set(ref, flight))
          pending.add(flight)
        }
        if (pending.size > 0) {
          throwIfWorkspaceCleanupScanAborted(signal)
          await Promise.all(pending)
          throwIfWorkspaceCleanupScanAborted(signal)
        }
        if (livePrs.some((ref) => unverifiedPrsLower.has(ref.toLowerCase()))) {
          effectiveHolds = { status: 'unverified' }
        }
      }
      const { blockers } = evaluateBotWorkspaceEvidence({
        summary,
        repo,
        store,
        input: candidate,
        prCache,
        botHomeKeys,
        automationIndex,
        orchestrationSnapshot,
        botItemsHolds: effectiveHolds,
        heldFileWorktreeIds,
        isSharedFolderMember: false,
        ownInstallationId,
        now: scannedAt,
        readPrVerifiedAt
      })
      const effective =
        isFolderRepo(repo) || summary.isMainWorktree
          ? blockers.filter((b) => b !== 'open-pr')
          : blockers
      return effective.length > 0
        ? { ...candidate, blockers: [...new Set([...candidate.blockers, ...effective])] }
        : candidate
    }
  }
}
