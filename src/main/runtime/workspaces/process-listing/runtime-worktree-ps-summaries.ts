import type { Worktree } from '#shared/worktree/types'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import { folderLineageEdgeOf } from '#shared/worktree/lineage/folder-lineage-parents'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { floatingWorkspaceToWorktree } from '#shared/workspace/identity/floating-workspace-worktree'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { getWorkspaceRowKindFacts } from '#shared/worktree/visibility/workspace-kinds'
import { readWorkspaceReviewPR } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import { withOwnerRepos } from '#shared/sidebar-list/feed-facts/workspace-rows'
import { UNCACHED_LINKED_PR_STATE } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { botOwnerOf, indexWorkspaceBots } from '../../../bots/workspaces/bot-workspace-place'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { knownHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import { runtimeVisibleFolderWorkspaces } from '../catalog/runtime-visible-catalog'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isLocalOnlyWorktreeMetaId } from '#shared/worktree/metadata/local-only-worktree-meta-ids'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { folderWorkspacePsSummary, sortStampSummaryFields } from './folder-workspace-ps-summary'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'

function hasOwnEntries(record: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!record) {
    return false
  }
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

export function buildRuntimeWorktreePsSummaries(args: {
  store: RuntimeStore | null
  resolvedWorktrees: readonly ResolvedWorktree[]
  platformByRepoId: ReadonlyMap<string, NodeJS.Platform>
  /** Only this workspace's rows (every host's copy); PTY liveness still reads every worktree. */
  worktreeId?: string
  /** Only the git workspaces it accepts. */
  lists?: (worktreeId: string) => boolean
  includeFloating?: boolean
}): Map<string, RuntimeWorktreePsSummary> {
  const summaries = new Map<string, RuntimeWorktreePsSummary>()
  // A same-id twin on another host has its own metadata; an unhosted row keeps the id-keyed read.
  const readMeta = (worktree: ResolvedWorktree): WorktreeMeta | undefined => {
    const hostId = worktree.identity?.executionHostId ?? worktree.hostId
    if (!hostId) {
      return args.store?.getWorktreeMeta(worktree.id)
    }
    if (hostId !== LOCAL_EXECUTION_HOST_ID && isLocalOnlyWorktreeMetaId(worktree.id)) {
      return undefined
    }
    return args.store?.peekWorktreeMetaForHost(worktree.id, hostId)
  }
  const ghCache = args.store?.getGitHubCache()
  const prCache = ghCache && hasOwnEntries(ghCache.pr) ? ghCache.pr : null
  const crossStoreLineage = args.store?.getAllCrossStoreWorkspaceLineage() ?? {}
  const workspaceLineage = args.store?.getAllWorkspaceLineage()
  const botOf = botOwnerLookup(args.store, args.resolvedWorktrees, workspaceLineage)
  const resolvedWorktrees =
    args.worktreeId === undefined
      ? args.resolvedWorktrees
      : args.resolvedWorktrees.filter((worktree) => worktree.id === args.worktreeId)
  for (const { worktree, repo } of withOwnerRepos(
    args.lists ? resolvedWorktrees.filter(({ id }) => args.lists?.(id)) : resolvedWorktrees,
    args.store?.getRepos() ?? []
  )) {
    const meta = readMeta(worktree)
    // Why: read the cache entry the desktop's PR lanes read; an uncached link keeps its badge as state 'unknown'.
    const cachedPR = prCache ? readWorkspaceReviewPR(worktree, repo, prCache) : null
    const linkedPR: RuntimeWorktreePsSummary['linkedPR'] = cachedPR
      ? {
          number: cachedPR.number,
          state: cachedPR.state,
          title: cachedPR.title,
          url: cachedPR.url,
          checksStatus: cachedPR.checksStatus,
          ...(cachedPR.checksSummary ? { checksSummary: cachedPR.checksSummary } : {})
        }
      : meta?.linkedPR != null
        ? { number: meta.linkedPR, state: UNCACHED_LINKED_PR_STATE }
        : null
    const lineage = worktree.lineage
    const recordedCrossStoreParent = crossStoreLineage[worktreeWorkspaceKey(worktree.id)]
    // Lineage keyed by workspace key belongs to the row whose instance recorded it.
    const crossStoreParent =
      recordedCrossStoreParent &&
      (!worktree.instanceId || recordedCrossStoreParent.childInstanceId === worktree.instanceId)
        ? recordedCrossStoreParent
        : undefined
    const priorWorktreeIds = meta?.priorWorktreeIds ?? worktree.priorWorktreeIds
    const hostId = meta?.hostId ?? worktree.hostId
    setPsSummary(summaries, {
      workspaceKind: 'git',
      worktreeId: worktree.id,
      repoId: worktree.repoId,
      ...(hostId ? { hostId } : {}),
      ...(worktree.identity ? { identity: worktree.identity } : {}),
      terminalPlatform: args.platformByRepoId.get(worktree.repoId) ?? process.platform,
      repo: repo?.displayName ?? worktree.repoId,
      path: worktree.path,
      // Session history follows a renamed or moved workspace to its older paths.
      ...(priorWorktreeIds?.length ? { priorWorktreeIds } : {}),
      branch: worktree.branch,
      isArchived: worktree.isArchived,
      isMainWorktree: worktree.isMainWorktree,
      hasHostSidebarActivity: false,
      ...getWorkspaceRowKindFacts(worktree, repo),
      ...botOf(worktreeWorkspaceKey(worktree.id), worktree),
      ...(worktree.botOwner ? { botOwner: worktree.botOwner } : {}),
      ...(worktree.removalError ? { removalError: worktree.removalError } : {}),
      ...(worktree.removing ? { removing: true } : {}),
      ...(worktree.removalRecorded ? { removalRecorded: true } : {}),
      ...(worktree.instanceId !== undefined ? { worktreeInstanceId: worktree.instanceId } : {}),
      ...(lineage?.worktreeInstanceId !== undefined
        ? { lineageWorktreeInstanceId: lineage.worktreeInstanceId }
        : {}),
      ...(lineage?.parentWorktreeInstanceId !== undefined
        ? { parentWorktreeInstanceId: lineage.parentWorktreeInstanceId }
        : {}),
      parentWorktreeId: worktree.parentWorktreeId,
      childWorktreeIds: worktree.childWorktreeIds,
      ...(crossStoreParent ? { crossStoreParent } : {}),
      ...(workspaceLineage
        ? {
            workspaceLineage: folderLineageEdgeOf(
              workspaceLineage[worktreeWorkspaceKey(worktree.id)],
              worktree.instanceId
            )
          }
        : {}),
      displayName: worktree.displayName,
      workspaceStatus: meta?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
      sortOrder: meta?.sortOrder ?? 0,
      ...(meta?.manualOrder !== undefined ? { manualOrder: meta.manualOrder } : {}),
      lastActivityAt: worktree.lastActivityAt,
      ...sortStampSummaryFields(worktree),
      ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {}),
      ...(worktree.creatorProvenance ? { creatorProvenance: worktree.creatorProvenance } : {}),
      linkedIssue: worktree.linkedIssue,
      linkedPR,
      linkedLinearIssue: meta?.linkedLinearIssue ?? null,
      linkedGitLabMR: meta?.linkedGitLabMR ?? null,
      linkedGitLabIssue: meta?.linkedGitLabIssue ?? null,
      linkedItems: getWorkspaceAttachments(meta ?? worktree),
      comment: meta?.comment ?? '',
      isPinned: meta?.isPinned ?? false,
      isActive: false,
      unread: meta?.isUnread ?? false,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      unverifiableTerminalCount: 0,
      lastOutputAt: null,
      preview: '',
      status: 'inactive',
      agents: []
    })
  }
  const projectGroupById = new Map(
    (args.store?.getProjectGroups() ?? []).map((group) => [group.id, group])
  )
  for (const folderWorkspace of runtimeVisibleFolderWorkspaces(args.store)) {
    const key = folderWorkspaceKey(folderWorkspace.id)
    if (args.worktreeId !== undefined && key !== args.worktreeId) {
      continue
    }
    const projectGroup = projectGroupById.get(folderWorkspace.projectGroupId)
    if (!projectGroup) {
      continue
    }
    const worktree = folderWorkspaceToWorktree(folderWorkspace)
    setPsSummary(summaries, {
      ...folderWorkspacePsSummary(worktree, projectGroup.name),
      ...botOf(key, worktree)
    })
  }
  if (args.includeFloating) {
    const floating = floatingWorkspaceToWorktree('')
    if (args.worktreeId === undefined || args.worktreeId === floating.id) {
      setPsSummary(summaries, folderWorkspacePsSummary(floating, floating.displayName))
    }
  }
  return summaries
}

type BotLookupRow = Worktree & Partial<Pick<ResolvedWorktree, 'parentWorktreeId' | 'lineage'>>

/** The bot a workspace is under, resolved through the host's single `botOwnerOf` resolver. */
function botOwnerLookup(
  store: RuntimeStore | null,
  worktrees: readonly ResolvedWorktree[],
  workspaceLineage: ReturnType<RuntimeStore['getAllWorkspaceLineage']> | undefined
) {
  const bots = store?.getBots() ?? []
  if (bots.length === 0) {
    return (): { bot?: string; botHome?: true } => ({})
  }
  const botByHome = new Map(bots.map((b) => [folderWorkspaceKey(b.folderWorkspaceId), b.name]))
  const homeOf = botHomeLookup(store, worktrees, undefined, workspaceLineage)
  return (key: WorkspaceKey, worktree: BotLookupRow): { bot?: string; botHome?: true } => {
    const home = homeOf(key, worktree)
    const bot = home ? botByHome.get(home) : undefined
    return bot ? (home === key ? { bot, botHome: true } : { bot }) : {}
  }
}

/** The local bot home a workspace belongs to, resolved via `botOwnerOf` (stamp or chain). */
export function botHomeLookup(
  store: RuntimeStore | null,
  worktrees: readonly BotLookupRow[],
  ownInstallationId = knownHostInstallationId(getCanonicalUserDataPath()),
  workspaceLineage = store?.getAllWorkspaceLineage?.()
): (key: WorkspaceKey, worktree: BotLookupRow) => WorkspaceKey | undefined {
  const homeByBotId = new Map(
    (store?.getBots() ?? []).map((b) => [b.id, folderWorkspaceKey(b.folderWorkspaceId)])
  )
  // Scope the projection to this walk: policy and metadata can change before the next listing.
  const worktreeLineage = store?.getAllWorktreeLineage?.()
  const projectedStore =
    store && worktreeLineage && workspaceLineage
      ? {
          getBots: () => store.getBots(),
          getSettings: () => store.getSettings?.(),
          getFolderWorkspace: (id: string) => store.getFolderWorkspace(id),
          peekWorktreeMetaForHost: store.peekWorktreeMetaForHost?.bind(store),
          getWorktreeLineage: (id: string) => worktreeLineage[id],
          getWorkspaceLineage: (key: WorkspaceKey) => workspaceLineage[key],
          getCrossStoreWorkspaceLineage: (key: WorkspaceKey) =>
            store.getCrossStoreWorkspaceLineage?.(key)
        }
      : store
  const opts = {
    ownInstallationId,
    // Built once: per row it costs bots x rows.
    botIndex: store ? indexWorkspaceBots(store) : undefined,
    rowsByHostIdentity: new Map(worktrees.map((row) => [getWorktreeHostIdentity(row), row]))
  }
  return (key, worktree) => {
    const owner = botOwnerOf(
      projectedStore,
      {
        ...worktree,
        workspaceId: key,
        executionHostId: worktree.identity?.executionHostId ?? worktree.hostId,
        lineageOrigin: worktree.lineage?.origin
      },
      opts
    )
    return owner?.kind === 'bot' &&
      (!ownInstallationId || !owner.installationId || owner.installationId === ownInstallationId)
      ? homeByBotId.get(owner.botId)
      : undefined
  }
}

function setPsSummary(
  summaries: Map<string, RuntimeWorktreePsSummary>,
  summary: RuntimeWorktreePsSummary
): void {
  summaries.set(runtimeWorktreePsRowKey(summary), summary)
}
