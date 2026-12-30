// Pass-level bot hold snapshot for manual Review workspaces scans (local and remote hosts).
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { CrossStoreWorkspaceLineage } from '#shared/worktree/lineage-types'
import type { Worktree } from '#shared/worktree/types'
import { loadedBotGroupHomeFolderIds } from '../../../bots/groups/bot-group-runtime-registry'
import type { RuntimeBotsPart } from '../../../runtime/agent-session/runtime-bots-part'
import type { HostPRCacheRuntime } from '../../../github/pull-requests/refresh/host-pr-cache-backfill'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  knownHostInstallationId,
  readExistingHostInstallationId
} from '../../../runtime/hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import {
  buildBotAutomationIndex,
  buildHeldFileWorktreeIds,
  evaluateBotWorkspaceEvidence,
  normalizePathForContainment,
  type BotAutomationIndex,
  type BotItemsCleanupHolds
} from './workspace-cleanup-bot-holds'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from './workspace-cleanup-bot-item-holds'
import { readBotOrchestrationSnapshotOffThread } from './workspace-cleanup-bot-orchestration'
import {
  collectWorktreePrItemRefs,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'
import { readWorkspaceCleanupPRVerifiedAt } from './workspace-cleanup-pr-backfill'
import { throwIfWorkspaceCleanupScanAborted } from './workspace-cleanup-scan-primitives'
import type { RuntimeHostPart } from '../../../runtime/construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../../runtime/orchestration/runtime-orchestration-part'

export type WorkspaceCleanupBotHoldsRuntime = HostPRCacheRuntime & {
  parts: {
    bots: { botItems?: RuntimeBotsPart['botItems'] }
    host: Pick<RuntimeHostPart, 'readStoreInstallationId'>
    orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>
  }
}

export type ManualScanBotHoldsSnapshot = {
  automationIndex: BotAutomationIndex
  annotateCandidate: (
    repo: Repo,
    candidate: WorkspaceCleanupCandidate
  ) => Promise<WorkspaceCleanupCandidate>
}

export type ManualScanBotHoldsSharedState = {
  automationIndex: BotAutomationIndex
  crossStoreLineage: Readonly<Record<string, CrossStoreWorkspaceLineage>>
  readOwnInstallationId: () => Promise<string | undefined>
  readBotHomeKeys: () => ReadonlySet<string>
  readExistingBotItemsStore: Parameters<typeof readBotItemsCleanupHolds>[0]['existingStore']
}

export function readManualScanBotHomeKeys(
  store: RuntimeStore,
  runtime: WorkspaceCleanupBotHoldsRuntime
): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const bot of store.getBots()) {
    keys.add(folderWorkspaceKey(bot.folderWorkspaceId))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: loadedBotGroupHomeFolderIds only performs a WeakMap lookup by runtime identity.
  for (const id of loadedBotGroupHomeFolderIds(runtime as OrcaRuntimeService)) {
    keys.add(folderWorkspaceKey(id))
  }
  return keys
}

function toSummaryStub(
  repo: Repo,
  src: Pick<
    WorkspaceCleanupCandidate,
    'worktreeId' | 'path' | 'displayName' | 'branch' | 'lastActivityAt'
  > & { isMainWorktree: boolean; isPinned: boolean; isArchived: boolean; createdAt?: number },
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

export async function readManualScanOwnInstallationId(
  runtime: WorkspaceCleanupBotHoldsRuntime
): Promise<string | undefined> {
  return (
    knownHostInstallationId(getCanonicalUserDataPath()) ??
    (await runtime.parts.host.readStoreInstallationId().catch(() => undefined)) ??
    (await readExistingHostInstallationId(getCanonicalUserDataPath()).catch(() => undefined))
  )
}

function addHeldPrsToSharedHolds(
  holds: Extract<BotItemsCleanupHolds, { status: 'ok' }>,
  heldPrsLower: Set<string>,
  path: string,
  refs: ReadonlySet<string>
): void {
  const key = normalizePathForContainment(path)
  refs.forEach((ref) => heldPrsLower.add(ref))
  if (!holds.byWorktreePath || !key) {
    return
  }
  const current = holds.byWorktreePath.get(key) ?? {
    dispatches: new Set<string>(),
    prsLower: new Set<string>(),
    automations: new Set<string>()
  }
  const next = new Map(holds.byWorktreePath)
  next.set(key, {
    ...current,
    prsLower: new Set([...current.prsLower, ...refs])
  })
  holds.byWorktreePath = next
}

/** Collects a bot hold snapshot for the given entries before their candidates stream to the UI. */
export async function collectManualScanBotHoldsSnapshot(args: {
  store: RuntimeStore
  runtime: WorkspaceCleanupBotHoldsRuntime
  getOrchestrationDb?: () => OrchestrationDb | null
  prCache: PRCacheView<PRInfo>
  entries: readonly { repo: Repo; worktree: Worktree }[]
  scannedAt: number
  signal?: AbortSignal
  shared?: ManualScanBotHoldsSharedState
}): Promise<ManualScanBotHoldsSnapshot | null> {
  const { store, runtime, prCache, scannedAt, signal, shared } = args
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

  let localBotHomeKeys: ReadonlySet<string> | undefined
  const readBotHomeKeys =
    shared?.readBotHomeKeys ??
    (() => (localBotHomeKeys ??= readManualScanBotHomeKeys(store, runtime)))
  const orchestrationSnapshot = await readBotOrchestrationSnapshotOffThread({
    getOrchestrationDb:
      args.getOrchestrationDb ?? (() => runtime.parts.orchestration.getExistingOrchestrationDb()),
    worktreeIds: localEntries.map(({ worktree }) => worktree.id),
    readBots: readBotHomeKeys,
    signal
  })
  throwIfWorkspaceCleanupScanAborted(signal)

  const botHomeKeys = readBotHomeKeys()
  const automationIndex = shared?.automationIndex ?? buildBotAutomationIndex(store)
  const crossStoreLineage = shared?.crossStoreLineage ?? store.getAllCrossStoreWorkspaceLineage()
  const ownInstallationId = await (shared?.readOwnInstallationId() ??
    readManualScanOwnInstallationId(runtime))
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
  const existingStore = shared
    ? shared.readExistingBotItemsStore
    : runtime.parts.bots.botItems && (() => runtime.parts.bots.botItems!.existingStore(false))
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
  const resolveDeltaPrHolds = async (repo: Repo, summary: RuntimeWorktreePsSummary) => {
    if (sharedHolds.status !== 'ok') {
      return sharedHolds
    }
    const meta =
      store.peekWorktreeMetaForHost(summary.worktreeId, LOCAL_EXECUTION_HOST_ID) ??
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
      const deltaPrs = [...missing.values()]
      const flight = readBotItemsCleanupHolds({
        existingStore,
        dispatches: [],
        prs: deltaPrs,
        automations: [],
        checkouts: [{ path: summary.path, dispatches: [], prs: deltaPrs, automations: [] }]
      })
        .then((delta) => {
          const target = delta.status === 'unverified' ? unverifiedPrsLower : queriedPrsLower
          keys.forEach((ref) => target.add(ref))
          if (delta.status === 'ok' && sharedHolds.status === 'ok') {
            const key = normalizePathForContainment(summary.path)
            addHeldPrsToSharedHolds(
              sharedHolds,
              heldPrsLower,
              summary.path,
              delta.byWorktreePath?.get(key)?.prsLower ?? delta.prsLower
            )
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
    return livePrs.some((ref) => unverifiedPrsLower.has(ref.toLowerCase()))
      ? ({ status: 'unverified' } as const)
      : sharedHolds
  }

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
      const effectiveHolds = await resolveDeltaPrHolds(repo, summary)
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
