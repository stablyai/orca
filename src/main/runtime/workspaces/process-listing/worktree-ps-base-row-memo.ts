import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type {
  CheckStatus,
  ProviderCheckSummary
} from '../../../../shared/github/pull-requests/pull-request-types'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineageEdge
} from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorkspaceRowKindFacts } from '../../../../shared/worktree/visibility/workspace-kinds'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { stampImmutableWorktreePsRow } from './worktree-ps-row-identity'

export type CachedReviewPR = {
  number: number
  state: string
  title?: string
  url?: string
  checksStatus?: CheckStatus
  checksSummary?: ProviderCheckSummary
}

export type GitWorktreePsBaseRowInput = {
  worktree: ResolvedWorktree
  repoDisplayName: string | undefined
  repoIsFolder: boolean
  meta: WorktreeMeta | undefined
  platform: NodeJS.Platform
  cachedPR: CachedReviewPR | null
  crossStoreParent: CrossStoreWorkspaceLineage | undefined
  hasWorkspaceLineage: boolean
  workspaceLineageRecord: WorkspaceLineageEdge | undefined
  bot: string | undefined
  botHome: true | undefined
}

export type FolderWorktreePsBaseRowInput = {
  folderWorkspace: FolderWorkspace
  projectGroupName: string
  hostId: ExecutionHostId
  bot: string | undefined
  botHome: true | undefined
}

const FOLDER_GUARD_KEYS = [
  'id',
  'projectGroupId',
  'name',
  'folderPath',
  'comment',
  'isArchived',
  'isUnread',
  'isPinned',
  'workspaceStatus',
  'sortOrder',
  'manualOrder',
  'lastActivityAt',
  'smartTier',
  'smartAt',
  'createdAt',
  'creatorProvenance',
  'linkedTask',
  'linkedItems',
  'linkedTaskSourceContext'
] as const satisfies readonly (keyof FolderWorkspace)[]

type GitEntry = {
  kind: 'git'
  input: GitWorktreePsBaseRowInput
  wMeta: [string | undefined, ExecutionHostId | undefined, readonly string[] | undefined]
  mMeta: [string | undefined, ExecutionHostId | undefined, readonly string[] | undefined]
  prSnap: [
    number | undefined,
    string | undefined,
    string | undefined,
    string | undefined,
    CheckStatus | undefined,
    ProviderCheckSummary | undefined
  ]
  row: RuntimeWorktreePsSummary
}

type FolderEntry = {
  kind: 'folder'
  projectGroupName: string
  hostId: ExecutionHostId
  bot: string | undefined
  botHome: true | undefined
  values: unknown[]
  row: RuntimeWorktreePsSummary
}

function sameGit(e: GitEntry, i: GitWorktreePsBaseRowInput): boolean {
  const { input: s, wMeta, mMeta, prSnap } = e
  const { worktree: w, meta: m, cachedPR: pr } = i
  return (
    s.worktree === w &&
    wMeta[0] === w.instanceId &&
    wMeta[1] === w.hostId &&
    wMeta[2] === w.priorWorktreeIds &&
    s.repoDisplayName === i.repoDisplayName &&
    s.repoIsFolder === i.repoIsFolder &&
    s.meta === m &&
    mMeta[0] === m?.instanceId &&
    mMeta[1] === m?.hostId &&
    mMeta[2] === m?.priorWorktreeIds &&
    s.platform === i.platform &&
    s.cachedPR === pr &&
    (pr === null ||
      (prSnap[0] === pr.number &&
        prSnap[1] === pr.state &&
        prSnap[2] === pr.title &&
        prSnap[3] === pr.url &&
        prSnap[4] === pr.checksStatus &&
        prSnap[5] === pr.checksSummary)) &&
    s.crossStoreParent === i.crossStoreParent &&
    s.hasWorkspaceLineage === i.hasWorkspaceLineage &&
    s.workspaceLineageRecord === i.workspaceLineageRecord &&
    s.bot === i.bot &&
    s.botHome === i.botHome
  )
}

function sameFolder(e: FolderEntry, i: FolderWorktreePsBaseRowInput): boolean {
  if (
    e.projectGroupName !== i.projectGroupName ||
    e.hostId !== i.hostId ||
    e.bot !== i.bot ||
    e.botHome !== i.botHome
  ) {
    return false
  }
  const fw = i.folderWorkspace
  for (let k = 0; k < FOLDER_GUARD_KEYS.length; k += 1) {
    if (e.values[k] !== fw[FOLDER_GUARD_KEYS[k]]) {
      return false
    }
  }
  return true
}

/**
 * Reuses immutable Stage-A base `worktree.ps` summary rows while all Stage-A inputs match.
 * Cached rows carry a process-unique non-enumerable token so `WorktreeCatalogRowHashes` skips
 * deep comparison for unchanged idle rows; Stage-B passes must copy before mutating.
 */
export class WorktreePsBaseRowMemo {
  private readonly byRowKey = new Map<string, GitEntry | FolderEntry>()

  getGitRow(rowKey: string, input: GitWorktreePsBaseRowInput): RuntimeWorktreePsSummary | null {
    const known = this.byRowKey.get(rowKey)
    return known?.kind === 'git' && sameGit(known, input) ? known.row : null
  }

  rememberGitRow(
    rowKey: string,
    input: GitWorktreePsBaseRowInput,
    row: RuntimeWorktreePsSummary
  ): RuntimeWorktreePsSummary {
    const stamped = stampImmutableWorktreePsRow(row)
    const { worktree: w, meta: m, cachedPR: pr } = input
    this.byRowKey.set(rowKey, {
      kind: 'git',
      input,
      wMeta: [w.instanceId, w.hostId, w.priorWorktreeIds],
      mMeta: [m?.instanceId, m?.hostId, m?.priorWorktreeIds],
      prSnap: [pr?.number, pr?.state, pr?.title, pr?.url, pr?.checksStatus, pr?.checksSummary],
      row: stamped
    })
    return stamped
  }

  getFolderRow(
    rowKey: string,
    input: FolderWorktreePsBaseRowInput
  ): RuntimeWorktreePsSummary | null {
    const known = this.byRowKey.get(rowKey)
    return known?.kind === 'folder' && sameFolder(known, input) ? known.row : null
  }

  rememberFolderRow(
    rowKey: string,
    input: FolderWorktreePsBaseRowInput,
    row: RuntimeWorktreePsSummary
  ): RuntimeWorktreePsSummary {
    const stamped = stampImmutableWorktreePsRow(row)
    const fw = input.folderWorkspace
    this.byRowKey.set(rowKey, {
      kind: 'folder',
      projectGroupName: input.projectGroupName,
      hostId: input.hostId,
      bot: input.bot,
      botHome: input.botHome,
      values: FOLDER_GUARD_KEYS.map((key) => fw[key]),
      row: stamped
    })
    return stamped
  }

  /** After a full unfiltered scan: evict rows no longer present so removed worktrees cannot leak. */
  keepOnly(rowKeys: ReadonlySet<string>): void {
    for (const key of this.byRowKey.keys()) {
      if (!rowKeys.has(key)) {
        this.byRowKey.delete(key)
      }
    }
  }
}

export function sortStampSummaryFields(
  worktree: Pick<Worktree, 'smartTier' | 'smartAt'>
): Pick<RuntimeWorktreePsSummary, 'smartTier' | 'smartAt' | 'sortedByStamps'> {
  if (!ORCA_SIDEBAR_INPUTS_IS_MAIN) {
    return {}
  }
  return {
    sortedByStamps: true,
    ...(worktree.smartTier !== undefined
      ? { smartTier: worktree.smartTier, smartAt: worktree.smartAt }
      : {})
  }
}

export function buildFolderWorktreePsSummary(
  input: FolderWorktreePsBaseRowInput
): RuntimeWorktreePsSummary {
  const worktree = folderWorkspaceToWorktree(input.folderWorkspace)
  return {
    workspaceKind: 'folder-workspace',
    worktreeId: worktree.id,
    repoId: worktree.repoId,
    // The phone names a row's machine from hostId; without it an SSH folder reads as local.
    hostId: worktree.hostId,
    repo: input.projectGroupName,
    path: worktree.path,
    branch: worktree.branch,
    isArchived: worktree.isArchived,
    isMainWorktree: worktree.isMainWorktree,
    hasHostSidebarActivity: false,
    ...getWorkspaceRowKindFacts(worktree, undefined),
    ...(input.bot ? (input.botHome ? { bot: input.bot, botHome: true } : { bot: input.bot }) : {}),
    ...(worktree.instanceId !== undefined ? { worktreeInstanceId: worktree.instanceId } : {}),
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: worktree.displayName,
    workspaceStatus: worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    sortOrder: worktree.sortOrder ?? 0,
    ...(worktree.manualOrder !== undefined ? { manualOrder: worktree.manualOrder } : {}),
    lastActivityAt: worktree.lastActivityAt,
    ...sortStampSummaryFields(worktree),
    ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {}),
    ...(worktree.creatorProvenance ? { creatorProvenance: worktree.creatorProvenance } : {}),
    linkedIssue: worktree.linkedIssue ?? null,
    linkedPR: null,
    linkedLinearIssue: worktree.linkedLinearIssue ?? null,
    linkedGitLabMR: worktree.linkedGitLabMR ?? null,
    linkedGitLabIssue: worktree.linkedGitLabIssue ?? null,
    linkedItems: getWorkspaceAttachments(worktree),
    comment: worktree.comment,
    isPinned: worktree.isPinned,
    isActive: false,
    unread: worktree.isUnread,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    sidebarStatus: 'inactive',
    agents: []
  }
}
