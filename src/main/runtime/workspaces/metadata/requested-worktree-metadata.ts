import { LINEAGE_PARENT_CHANGED } from '#shared/worktree/lineage-parent-changed'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { MobileDiffReviewMutation } from '../../../../shared/file-review/diff-comment-types'
import type { CrossStoreParentRef } from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitPushTarget, WorkspaceBotOwner } from '../../../../shared/worktree/types'

export type RequestedWorktreeMetadata = Omit<Partial<WorktreeMeta>, 'pushTarget' | 'baseRef'> & {
  pushTarget?: GitPushTarget | null
  baseRef?: string | null
  /** Paired Hand to bot owner stamp; verified against this store's installationId. */
  handedOverBotOwner?: WorkspaceBotOwner
  /** `displayName` is written only while nobody named the workspace. */
  onlyIfNameAutomatic?: boolean
  lineage?: {
    parentWorktree?: string
    /** path: and name: in parentWorktree may name a folder workspace. */
    matchFolderWorkspaces?: boolean
    crossStoreParent?: CrossStoreParentRef
    crossStoreParentIsBotHome?: true
    handoverId?: string
    noParent?: boolean
    /** Write only while the current parent is this workspace key; else refuse, so a newer move stands. */
    ifParentWorkspace?: string
    /** A bot home as the new parent also becomes the owner; other moves leave the owner alone. */
    takeBotOwnership?: true
  }
} & MobileDiffReviewMutation

/** A host's saved parent can be hidden from the current sidebar projection. */
export function prepareLineageMove(
  store: RuntimeStore,
  target: HostWorktreeTarget,
  instance: string | undefined,
  lineage: RequestedWorktreeMetadata['lineage'],
  projectedParent: (store: RuntimeStore, worktreeId: string) => string | null
) {
  const currentParent = (worktreeId: string) => {
    const saved = store.parts?.metadata?.getLineageForPruning?.()
    if (saved) {
      const key = worktreeWorkspaceKey(worktreeId)
      const local = saved.worktreeLineage[worktreeId]?.parentWorktreeId
      return (
        saved.crossStoreLineage[key]?.parent.workspaceKey ??
        saved.workspaceLineage[key]?.parentWorkspaceKey ??
        (local ? worktreeWorkspaceKey(local) : null)
      )
    }

    return projectedParent(store, worktreeId)
  }
  let rememberMove: (() => void) | undefined
  const beforeWrite = () => {
    if (
      lineage?.ifParentWorkspace !== undefined &&
      currentParent(target.id) !== lineage.ifParentWorkspace
    ) {
      throw new Error(`${LINEAGE_PARENT_CHANGED}: the workspace was moved since.`)
    }
    if (lineage?.handoverId && lineage.ifParentWorkspace === undefined) {
      rememberMove = instance
        ? store.parts?.metadata?.captureHandover?.(target, instance, lineage.handoverId)
        : undefined
      if (!rememberMove) {
        throw new Error('Cannot capture the workspace placement.')
      }
    }
  }
  return {
    beforeWrite,
    afterWrite: () => rememberMove?.(),
    restoreIfRequested: () => {
      if (!lineage?.handoverId || lineage.ifParentWorkspace === undefined) {
        return false
      }
      beforeWrite()
      if (!store.parts?.metadata?.restoreHandover?.(target, lineage.handoverId)) {
        throw new Error(`${LINEAGE_PARENT_CHANGED}: the temporary placement is no longer current.`)
      }
      return true
    }
  }
}
