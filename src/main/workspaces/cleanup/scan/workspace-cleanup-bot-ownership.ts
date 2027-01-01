// Host-scoped bot ownership, bot-home lineage, hand-over, and manual-reparent predicates for cleanup.
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { WorktreeLineage } from '#shared/worktree/lineage-types'

export function readLocalWorktreeMeta(
  store: RuntimeStore,
  worktreeId: string
): WorktreeMeta | undefined {
  return store.peekWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
}

export function isLocalBotOwnerCreated(
  meta: WorktreeMeta | undefined,
  ownInstallationId: string | undefined
): boolean {
  return (
    meta?.botOwner?.how === 'created' &&
    ownInstallationId !== undefined &&
    meta.botOwner.installationId === ownInstallationId
  )
}

/** True when the worktree's lineage chain sits under a bot home (not a plain human worktree). */
export function isWorktreeUnderBotHome(
  summary: Pick<
    RuntimeWorktreePsSummary,
    'worktreeId' | 'parentWorktreeId' | 'workspaceLineage' | 'crossStoreParent'
  >,
  store: RuntimeStore,
  botHomeKeys: ReadonlySet<string>
): boolean {
  if (summary.crossStoreParent?.parent.botOwned) {
    return true
  }
  if (botHomeKeys.size === 0) {
    return false
  }
  const folderEdges = store.getAllWorkspaceLineage()
  const parentEdges = store.getAllWorktreeLineage()
  const seen = new Set<string>()
  let currentId: string | null = summary.worktreeId
  for (let depth = 0; currentId !== null && !seen.has(currentId) && depth < 32; depth++) {
    seen.add(currentId)
    const folderKey =
      currentId === summary.worktreeId
        ? (summary.workspaceLineage?.parentWorkspaceKey ??
          folderEdges[worktreeWorkspaceKey(currentId)]?.parentWorkspaceKey)
        : folderEdges[worktreeWorkspaceKey(currentId)]?.parentWorkspaceKey
    if (folderKey && botHomeKeys.has(folderKey)) {
      return true
    }
    const edge: WorktreeLineage | undefined = parentEdges[currentId]
    currentId =
      currentId === summary.worktreeId
        ? (summary.parentWorktreeId ?? edge?.parentWorktreeId ?? null)
        : (edge?.parentWorktreeId ?? null)
  }
  return false
}

/** True when a worktree was explicitly handed over from human work rather than created by a bot. */
export function isHandedOverWorkspace(
  summary: Pick<RuntimeWorktreePsSummary, 'worktreeId' | 'crossStoreParent'>,
  source: RuntimeStore,
  meta = readLocalWorktreeMeta(source, summary.worktreeId)
): boolean {
  const store = source.parts?.metadata?.savedLineageReader?.() ?? source
  if (
    store.getCrossStoreWorkspaceLineage?.(worktreeWorkspaceKey(summary.worktreeId))?.capture
      .source === 'bot-hand-over' ||
    store.getWorktreeLineage?.(summary.worktreeId)?.capture?.source === 'bot-hand-over' ||
    meta?.botOwner?.how === 'handed-over' ||
    summary.crossStoreParent?.capture.source === 'bot-hand-over'
  ) {
    return true
  }
  const edge = store.getAllWorkspaceLineage()[worktreeWorkspaceKey(summary.worktreeId)]
  return edge?.capture.source === 'bot-hand-over'
}

/** True when a user manually moved this worktree or any ancestor under a non-bot worktree or folder. */
export function hasManualNonBotParent(
  summary: Pick<RuntimeWorktreePsSummary, 'worktreeId' | 'parentWorktreeId'>,
  source: RuntimeStore,
  underBotHome: boolean
): boolean {
  const store = source.parts?.metadata?.savedLineageReader?.() ?? source
  if (underBotHome) {
    return false
  }
  const wsEdges = store.getAllWorkspaceLineage()
  const parentEdges = store.getAllWorktreeLineage()
  const seen = new Set<string>()
  let currentId: string | null = summary.worktreeId
  for (let depth = 0; currentId !== null && !seen.has(currentId) && depth < 32; depth++) {
    seen.add(currentId)
    const remote = store.getCrossStoreWorkspaceLineage?.(worktreeWorkspaceKey(currentId))
    const parentEdge: WorktreeLineage | undefined = parentEdges[currentId]
    if (
      (remote && !remote.parent.botOwned) ||
      wsEdges[worktreeWorkspaceKey(currentId)]?.origin === 'manual' ||
      parentEdge?.origin === 'manual'
    ) {
      return true
    }
    currentId =
      depth === 0
        ? (summary.parentWorktreeId ?? parentEdge?.parentWorktreeId ?? null)
        : (parentEdge?.parentWorktreeId ?? null)
  }
  return false
}
