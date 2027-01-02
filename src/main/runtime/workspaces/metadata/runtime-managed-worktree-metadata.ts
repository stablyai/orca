import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import type { WorkspaceBotOwner, Worktree } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeSortOrderUpdate } from '../../../../shared/worktree/metadata/sort-order-update'
import { stripOrcaProvenanceMetaUpdates } from '../../../workspaces/removal/worktree-removal-safety'
import { isRemovedFolderWorkspaceInstance } from '../../../workspaces/catalog/folder-workspace-meta-presence'
import { botOwnerUnderParent, pairedBotOwner } from './bot-owner-after-move'
import type { RequestedWorktreeMetadata } from './requested-worktree-metadata'
import { withoutNameOnceChosen } from './name-only-while-automatic'
import { worktreeRowTarget } from '../../../persistence/host-qualified-worktree-meta'
import {
  writeWorktreeSortOrder,
  type WorktreeSortOrderRequest
} from '../../../persistence/worktree-sort-order-write'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  isWslMoveSourceHost,
  isWslMoveWorkspaceBlocked,
  shouldDropWslMoveProjectUpdate,
  wslMoveProjectRefForWorkspace
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { RuntimeLineageError, explicitParentError } from '../lineage/runtime-lineage-error'
import type { ResolvedWorkspaceParent } from '../lineage/runtime-worktree-lineage-resolution'
import { assertParentInAnotherStore } from '../lineage/cross-store-parent-store-check'
import { LINEAGE_PARENT_CHANGED } from '../../../../shared/worktree/lineage-parent-changed'
import {
  HOSTED_REVIEW_LINK_KEYS,
  canonicalHostedReviewBranchIdentity,
  hasHostedReviewLink,
  linksNewHostedReview
} from '#shared/worktree/hosted-review/hosted-review-links'
import { belongsToAnotherBranch } from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import { pickWorkspaceAttachmentFields } from '#shared/workspace-attachments/workspace-attachment-legacy'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../catalog/workspace-selector-candidates'

export type RuntimeManagedWorktreeMetadataPorts = {
  resolveWorktree: (selector: string) => Promise<ResolvedWorktree>
  /** The parent by its real kind; throws `selector_not_found` when absent. */
  resolveParent: (
    selector: string,
    options: { matchFolders: boolean }
  ) => Promise<ResolvedWorkspaceParent>
  validateParent: (worktree: ResolvedWorktree, parent: ResolvedWorktree) => void
  assertVisible?: (worktree: ResolvedWorktree) => void
  assertParentVisible?: (parent: ResolvedWorkspaceParent, selector: string) => void
  readStoreInstallationId?: () => Promise<string | undefined>
  invalidateResolved: () => void
  invalidateScan: (repoId: string) => void
  notifyChanged: (repoId: string) => void
  showWorktree: (selector: string, hostId?: ExecutionHostId) => Promise<Worktree>
}

export async function updateRuntimeManagedWorktreeMetadata(args: {
  selector: string
  updates: RequestedWorktreeMetadata
  /** Read from Git when the listed branch may be out of date; null when detached or unreadable. */
  currentBranch?: string | null
  store: RuntimeStore
  ports: RuntimeManagedWorktreeMetadataPorts
}): Promise<Worktree> {
  const worktree = await args.ports.resolveWorktree(args.selector)
  const { lineage, handedOverBotOwner, onlyIfNameAutomatic, ...metaUpdates } = args.updates
  const folderParent = lineage?.parentWorktree ? folderParentKey(lineage.parentWorktree) : undefined
  const previousParentRepoId = lineage
    ? splitWorktreeId(args.store.getWorktreeLineage(worktree.id)?.parentWorktreeId ?? '')?.repoId
    : undefined
  let nextParentRepoId: string | undefined
  let homeOwner: WorkspaceBotOwner | undefined
  const executionHostId = worktree.identity?.executionHostId ?? worktree.hostId
  if (
    isWslMoveSourceHost(executionHostId) &&
    shouldDropWslMoveProjectUpdate(
      args.store,
      wslMoveProjectRefForWorkspace(worktree.id),
      lineage ? args.updates : metaUpdates
    )
  ) {
    return worktree
  }
  const target = worktreeRowTarget(args.store, { id: worktree.id, hostId: executionHostId })
  if (!target) {
    throw new Error('selector_ambiguous')
  }
  if (lineage?.parentWorktree && !folderParent) {
    args.ports.invalidateResolved()
    args.ports.invalidateScan(worktree.repoId)
  }
  const clearPushTarget = metaUpdates.pushTarget === null
  const clearBaseRef = metaUpdates.baseRef === null
  const normalized: Partial<WorktreeMeta> = {
    ...metaUpdates,
    pushTarget: metaUpdates.pushTarget ?? undefined,
    baseRef: metaUpdates.baseRef ?? undefined
  }
  const persisted: Partial<WorktreeMeta> = omitUndefinedProperties(
    normalized.displayName !== undefined
      ? { ...normalized, pendingFirstAgentMessageRename: false, firstAgentMessageRenameError: null }
      : normalized
  )
  if (clearPushTarget) {
    persisted.pushTarget = undefined
  }
  if (clearBaseRef) {
    persisted.baseRef = undefined
  }
  Object.assign(persisted, reviewLinkUpdates(worktree, metaUpdates, args.currentBranch))
  // Checked just before each write, with no await between, so nothing moves or hides it in between.
  const assertParentUnchanged = (): void => {
    args.ports.assertVisible?.(worktree)
    if (
      lineage?.ifParentWorkspace !== undefined &&
      currentParentWorkspaceKey(args.store, worktree.id) !== lineage.ifParentWorkspace
    ) {
      throw new Error(`${LINEAGE_PARENT_CHANGED}: the workspace was moved since.`)
    }
  }
  if (lineage?.noParent === true) {
    assertParentUnchanged()
    args.store.removeWorktreeLineage(target)
  } else if (lineage?.crossStoreParent) {
    // Trusted like any paired mutation, unverified here: a forged ref only nests falsely and readers drop cycles.
    await assertParentInAnotherStore(
      lineage.crossStoreParent,
      async () => await args.ports.readStoreInstallationId?.()
    )
    if (!worktree.instanceId) {
      throw new RuntimeLineageError(
        'LINEAGE_PARENT_CONTEXT_MISSING',
        'Worktree instance identity or lineage storage was unavailable.'
      )
    }
    assertParentUnchanged()
    const recorded = args.store.setCrossStoreWorkspaceLineage(
      {
        childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
        childInstanceId: worktree.instanceId,
        parent: lineage.crossStoreParent,
        origin: 'manual',
        capture: {
          source: lineage.crossStoreParentIsBotHome ? 'bot-hand-over' : 'manual-action',
          confidence: 'explicit'
        },
        createdAt: Date.now()
      },
      target.hostId
    )
    if (!recorded) {
      throw new RuntimeLineageError(
        'LINEAGE_PARENT_CONTEXT_CONFLICT',
        'A same-id workspace on another host owns this lineage.'
      )
    }
  } else if (lineage?.parentWorktree) {
    const parent = await args.ports
      .resolveParent(lineage.parentWorktree, {
        matchFolders: lineage.matchFolderWorkspaces === true
      })
      .catch((error: unknown) => {
        throw explicitParentError(error)
      })
    const installationId =
      parent.type === 'folder' && lineage.takeBotOwnership
        ? await args.ports.readStoreInstallationId?.()
        : undefined
    assertParentUnchanged()
    try {
      args.ports.assertParentVisible?.(parent, lineage.parentWorktree)
    } catch (error) {
      throw explicitParentError(error)
    }
    homeOwner = botOwnerUnderParent(args.store, target, parent, installationId)
    const recorded =
      parent.type === 'folder'
        ? recordFolderParent(args.store, target, worktree, parent)
        : recordWorktreeParent(args, target, worktree, parent.worktree)
    if (parent.type === 'worktree') {
      nextParentRepoId = parent.worktree.repoId
    }
    if (!recorded) {
      throw new RuntimeLineageError(
        'LINEAGE_PARENT_CONTEXT_CONFLICT',
        'A same-id workspace on another host owns this lineage.'
      )
    }
  }
  const metadataUpdates = stripOrcaProvenanceMetaUpdates(persisted)
  const botOwner = handedOverBotOwner
    ? pairedBotOwner(args.store, target, handedOverBotOwner, lineage)
    : homeOwner
  if (botOwner || lineage?.noParent === true) {
    metadataUpdates.botOwner = botOwner
  }
  // Recheck removal and visibility: an earlier resolution snapshot may predate removal or cutover (#22712).
  args.ports.assertVisible?.(worktree)
  if (isRemovedFolderWorkspaceInstance(args.store, worktree.id, executionHostId)) {
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  const written = onlyIfNameAutomatic
    ? withoutNameOnceChosen(args.store, target, worktree.branch, metadataUpdates)
    : metadataUpdates
  args.store.setWorktreeMeta(target, written)
  // Push explicitly for CLI mutations outside renderer optimistic updates.
  args.ports.invalidateResolved()
  args.ports.notifyChanged(worktree.repoId)
  if (lineage) {
    for (const repoId of new Set([previousParentRepoId, nextParentRepoId])) {
      if (repoId && repoId !== worktree.repoId) {
        args.ports.notifyChanged(repoId)
      }
    }
  }
  return args.ports.showWorktree(`id:${worktree.id}`, executionHostId)
}

/** Saves the branch a review is linked on, and drops a push target left from the previous branch. */
function reviewLinkUpdates(
  worktree: ResolvedWorktree,
  requested: RequestedWorktreeMetadata,
  currentBranch: string | null | undefined
): Partial<WorktreeMeta> {
  const links = normalizeWorkspaceAttachmentUpdate(worktree, {
    ...requested,
    pushTarget: undefined,
    baseRef: undefined
  })
  // Adding an issue re-sends the unchanged link; that must not hide the switch.
  const relinks = requested.linkedItemsSelectionChanged !== false && hasHostedReviewLink(requested)
  if (!relinks && !linksNewHostedReview(links, worktree)) {
    return {}
  }
  const dropsTarget =
    requested.pushTarget === undefined &&
    belongsToAnotherBranch(worktree, currentBranch ?? worktree.branch)
  return {
    ...(currentBranch
      ? { reviewLinkBranch: canonicalHostedReviewBranchIdentity(currentBranch) }
      : {}),
    ...(dropsTarget ? { pushTarget: undefined } : {}),
    // The store restores the target unless the update names the review it selects.
    ...(dropsTarget && requested.linkedItems
      ? pickWorkspaceAttachmentFields(links, HOSTED_REVIEW_LINK_KEYS)
      : {})
  }
}

export function persistRuntimeManagedWorktreeSortOrder(args: {
  orderedIds: WorktreeSortOrderRequest['orderedIds']
  hostIds?: WorktreeSortOrderRequest['hostIds']
  store: RuntimeStore
  invalidateResolved: () => void
  /** `sortOrders` omitted: the repo has same-id copies, which an id-keyed patch cannot tell apart. */
  notifyChanged: (repoId: string, sortOrders?: WorktreeSortOrderUpdate[]) => void
}): { updated: number } {
  const repos = createRepoRowExecutionHostLookup(args.store.getRepos())
  // Skip moving projects but save/publish the rest; report only written orders.
  const updates = writeWorktreeSortOrder(
    args.store,
    { orderedIds: args.orderedIds, hostIds: args.hostIds },
    (worktreeId) => isWslMoveWorkspaceBlocked(args.store, worktreeId),
    Date.now(),
    repos
  )
  if (updates.length === 0) {
    return { updated: 0 }
  }
  args.invalidateResolved()
  const updatesByRepo = new Map<string, WorktreeSortOrderUpdate[]>()
  for (const update of updates) {
    const repoId = splitWorktreeId(update.worktreeId)?.repoId
    if (repoId) {
      updatesByRepo.set(repoId, [...(updatesByRepo.get(repoId) ?? []), update])
    }
  }
  for (const [repoId, sortOrders] of updatesByRepo) {
    const isTwin = repos.registrationHostsFor(repoId).size > 1
    args.notifyChanged(repoId, isTwin ? undefined : sortOrders)
  }
  return { updated: updates.length }
}

type HostTarget = NonNullable<ReturnType<typeof worktreeRowTarget>>

// A folder parent may live on a different host from its child; only a unique folder id is required.
function recordFolderParent(
  store: RuntimeStore,
  target: HostTarget,
  worktree: ResolvedWorktree,
  parent: Extract<ResolvedWorkspaceParent, { type: 'folder' }>
): unknown {
  if (!worktree.instanceId) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_MISSING',
      'Worktree instance identity or lineage storage was unavailable.'
    )
  }
  return store.setFolderParentLineage(target, {
    childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
    childInstanceId: worktree.instanceId,
    parentWorkspaceKey: folderWorkspaceKey(parent.folderWorkspace.id),
    parentInstanceId: parent.folderWorkspace.id,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: Date.now()
  })
}

function recordWorktreeParent(
  args: { store: RuntimeStore; ports: RuntimeManagedWorktreeMetadataPorts },
  target: HostTarget,
  worktree: ResolvedWorktree,
  parent: ResolvedWorktree
): unknown {
  args.ports.validateParent(worktree, parent)
  if (!worktree.instanceId || !parent.instanceId) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_MISSING',
      'Worktree instance identity was unavailable.'
    )
  }
  return args.store.setWorktreeLineage(target, {
    worktreeId: worktree.id,
    worktreeInstanceId: worktree.instanceId,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.instanceId,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: Date.now()
  })
}

function omitUndefinedProperties<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as Partial<T>
}

/** `folder:<id>` or `id:folder:<id>` names a multi-repo folder workspace parent. */
function folderParentKey(selector: string): string | undefined {
  const raw = selector.startsWith('id:') ? selector.slice(3) : selector
  return parseWorkspaceKey(raw)?.type === 'folder' ? raw : undefined
}

/** The workspace key of a worktree's parent in this store, by whichever record holds it. */
function currentParentWorkspaceKey(store: RuntimeStore, worktreeId: string): string | null {
  const childKey = worktreeWorkspaceKey(worktreeId)
  const linked =
    store.getCrossStoreWorkspaceLineage(childKey)?.parent.workspaceKey ??
    store.getWorkspaceLineage(childKey)?.parentWorkspaceKey
  if (linked) {
    return linked
  }
  const parent = store.getWorktreeLineage(worktreeId)?.parentWorktreeId
  return parent ? worktreeWorkspaceKey(parent) : null
}
