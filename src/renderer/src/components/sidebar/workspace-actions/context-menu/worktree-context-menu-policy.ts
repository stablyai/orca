import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { createContext } from 'react'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../../../shared/new-workspace/new-workspace-dialog-repo'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'
import { getProjectedWorktreeLineage } from '../../../../../../shared/worktree/lineage/workspace-lineage-graph'
import { getWorkspaceStatus } from '../../../../../../shared/workspace/status/workspace-statuses'
import { translate } from '@/i18n/i18n'
import {
  workspaceKeyOfRow,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Translate } from '@/i18n/use-translate'
import { lineageStoreKeyOfRow } from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { isTopLevelBotWorkspace } from '../../../../../../shared/bots/bot-homes'

export const WORKTREE_CONTEXT_MENU_SCOPE_ATTR = 'data-worktree-context-menu-scope'
export const WORKTREE_NATIVE_CONTEXT_MENU_ATTR = 'data-worktree-native-context-menu'
export const WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR = 'data-worktree-context-menu-portal-scope'
export const WorktreeContextMenuPortalScope = createContext<string | null>(null)
const CONTEXT_MENU_CLICK_SUPPRESSION_MS = 500
const DELETE_POSITION_RESTORE_MAX_FRAMES = 180
const DELETE_POSITION_RESTORE_STABLE_FRAMES = 6
// Keep the closing picker mounted through its PopoverContent exit animation.
export const PARENT_PICKER_EXIT_ANIMATION_MS = 200

export const EMPTY_CYCLIC_LINEAGE_IDS: ReadonlySet<string> = new Set()

// Reveal Developer on Option/Alt at right-click; altKey works across macOS, Windows and Linux.
export function shouldRevealWorktreeDeveloperMenu(args: {
  developerMenuRevealed: boolean
  isMultiContext: boolean
}): boolean {
  return args.developerMenuRevealed && !args.isMultiContext
}

export function hasWorktreeParentLink(
  worktree: Worktree,
  lineageById: AppState['worktreeLineageById'],
  workspaceLineageByChildKey: AppState['workspaceLineageByChildKey'],
  crossStoreLineageByStoreKey?: AppState['crossStoreLineageByStoreKey'],
  matchBotOwner?: (row: Pick<Worktree, 'botOwner' | 'hostId'>) => unknown
): boolean {
  const storeKey = lineageStoreKeyOfRow(worktree)
  return Boolean(
    getProjectedWorktreeLineage(worktree, lineageById) ||
    workspaceLineageByChildKey[workspaceKeyOfRow(worktree.id)] ||
    // A saved parent on another machine is removable even while it can't be found.
    (storeKey !== undefined &&
      crossStoreLineageByStoreKey?.[storeKey]?.[worktreeWorkspaceKey(worktree.id)]) ||
    // A workspace listed under an agent by durable botOwner alone still offers Move to Project.
    (!isTopLevelBotWorkspace(worktree) && matchBotOwner?.(worktree))
  )
}

function closestContextMenuElement(target: EventTarget | null, selector: string): Element | null {
  const maybeElement = target as {
    closest?: (selector: string) => Element | null
    parentElement?: { closest?: (selector: string) => Element | null }
  } | null
  return (
    maybeElement?.closest?.(selector) ?? maybeElement?.parentElement?.closest?.(selector) ?? null
  )
}

export function shouldUseNativeContextMenu(target: EventTarget | null): boolean {
  return closestContextMenuElement(target, `[${WORKTREE_NATIVE_CONTEXT_MENU_ATTR}]`) !== null
}

export function isFromWorkspaceAgentRow(scope: Element, target: EventTarget | null): boolean {
  const row = closestContextMenuElement(target, '[data-workspace-agent-row]')
  return row?.closest(`[${WORKTREE_CONTEXT_MENU_SCOPE_ATTR}]`) === scope
}

/** A right-click on an agent row that this menu's owner rendered into a portal, such as its details hover. */
export function isOwnedWorktreeContextMenuPortal(
  target: EventTarget | null,
  scopeId: string
): boolean {
  const scope = closestContextMenuElement(target, `[${WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR}]`)
  if (scope?.getAttribute(WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR) !== scopeId) {
    return false
  }
  const row = closestContextMenuElement(target, '[data-workspace-agent-row]')
  return row !== null && scope.contains(row)
}

export function shouldIgnoreNestedWorktreeContextMenuScope(
  currentTarget: EventTarget,
  target: EventTarget | null
): boolean {
  const closestScope = closestContextMenuElement(target, `[${WORKTREE_CONTEXT_MENU_SCOPE_ATTR}]`)
  // Nested lineage previews own context menus even though they sit inside the parent DOM.
  return closestScope != null && closestScope !== currentTarget
}

export function shouldSuppressContextMenuFollowUpClick(
  contextMenuOpenedAt: number,
  now: number
): boolean {
  return (
    now - contextMenuOpenedAt >= 0 && now - contextMenuOpenedAt <= CONTEXT_MENU_CLICK_SUPPRESSION_MS
  )
}

export function getWorktreeParentPickerLabel(
  validParentWorktreeId: string | null,
  t: Translate = translate
): string {
  return validParentWorktreeId
    ? t(
        'auto.components.sidebar.WorktreeContextMenu.changeParentWorkspace',
        'Change Parent Worktree...'
      )
    : t('auto.components.sidebar.WorktreeContextMenu.setParentWorkspace', 'Set Parent Worktree...')
}

export function isWorktreeParentPickerDisabled(args: {
  isDeleting: boolean
  eligibleParentCount: number
}): boolean {
  return args.isDeleting || args.eligibleParentCount === 0
}

export function canCreateChildWorktree(args: {
  repo: Repo | null | undefined
  folderWorkspaceId: string | null
  worktree: Pick<Worktree, 'isArchived'>
}): boolean {
  return (
    args.repo != null &&
    isGitRepoKind(args.repo) &&
    getNewWorkspaceDialogEligibleRepos([args.repo]).length > 0 &&
    !args.folderWorkspaceId &&
    !args.worktree.isArchived
  )
}

export function resolveChildWorktreeRepository(
  repos: readonly Repo[],
  worktree: Worktree,
  folderWorkspaceId: string | null
): Repo | null {
  const repo = resolveReviewRepository(repos, {
    ...worktree,
    // Unstamped clicked rows are local, regardless of the active workspace's owner.
    hostId:
      worktree.hostId ??
      (worktree.runtimeOwnerEnvironmentId?.trim() ? undefined : LOCAL_EXECUTION_HOST_ID)
  })
  return canCreateChildWorktree({ repo, worktree, folderWorkspaceId }) ? repo : null
}

export function getChildWorktreeComposerData(
  state: Pick<AppState, 'repos' | 'projectHostSetups'>,
  worktree: Worktree,
  folderWorkspaceId: string | null
) {
  const repo = resolveChildWorktreeRepository(state.repos, worktree, folderWorkspaceId)
  if (!repo) {
    return null
  }
  return {
    initialRepoId: repo.id,
    initialWorkspaceTarget: getRepoWorkspaceCreationTargetHint(repo, state.projectHostSetups),
    initialParentWorktreeId: worktree.id
  }
}

export function getWorktreeParentPickerAnchor(
  scope: HTMLElement | null,
  worktreeId: string
): HTMLElement | null {
  const dragRow = scope?.closest<HTMLElement>('[data-worktree-drag-id]')
  if (dragRow?.dataset.worktreeDragId === worktreeId) {
    return dragRow
  }
  return scope
}

export function shouldRemoveProjectFromContextMenu(
  repo: Pick<Repo, 'id'> | null | undefined,
  worktree: Pick<Worktree, 'isMainWorktree'>
): boolean {
  return repo != null && worktree.isMainWorktree
}

export function isContextWorktreeDeletable(
  worktree: Pick<Worktree, 'isMainWorktree'>,
  repo: Pick<Repo, 'kind'> | null | undefined
): boolean {
  return repo != null && !worktree.isMainWorktree
}

function findSidebarVirtualRowByKey(sidebar: Element, rowKey: string): HTMLElement | null {
  return (
    Array.from(sidebar.querySelectorAll<HTMLElement>('[data-worktree-virtual-row]')).find(
      (element) => element.getAttribute('data-worktree-virtual-row-key') === rowKey
    ) ?? null
  )
}

export function shouldContinueDeleteSiblingPositionRestore(args: {
  attempts: number
  stableFrames: number
}): boolean {
  // Stop restoring once position settles so user scrolling wins during slow deletes.
  return (
    args.attempts < DELETE_POSITION_RESTORE_MAX_FRAMES &&
    args.stableFrames < DELETE_POSITION_RESTORE_STABLE_FRAMES
  )
}

export function preserveDeleteSiblingPosition(scope: HTMLElement | null): () => void {
  const sidebar = scope?.closest('[data-worktree-sidebar]')
  const row = scope?.closest('[data-worktree-virtual-row]')
  if (!(sidebar instanceof HTMLElement) || !(row instanceof HTMLElement)) {
    return () => {}
  }
  const rows = Array.from(sidebar.querySelectorAll<HTMLElement>('[data-worktree-virtual-row]'))
    .map((element) => ({ element, top: element.getBoundingClientRect().top }))
    .sort((a, b) => a.top - b.top)
    .map(({ element }) => element)
  const rowIndex = rows.indexOf(row)
  const anchorRow = rows[rowIndex + 1] ?? rows[rowIndex - 1] ?? null
  const anchorKey = anchorRow?.getAttribute('data-worktree-virtual-row-key')
  const rowKey = row.getAttribute('data-worktree-virtual-row-key')
  if (!anchorKey || !rowKey) {
    return () => {}
  }
  const previousScrollTop = sidebar.scrollTop
  const previousScrollHeight = sidebar.scrollHeight
  const desiredTop = row.getBoundingClientRect().top
  supersedeVirtualizedScrollAnchorRestore(sidebar)

  return () => {
    let attempts = 0
    let stableFrames = 0
    const restore = (): void => {
      const currentSidebar = document.querySelector('[data-worktree-sidebar]')
      if (!(currentSidebar instanceof HTMLElement)) {
        return
      }
      const currentTarget = findSidebarVirtualRowByKey(currentSidebar, rowKey)
      const currentAnchor = currentTarget ?? findSidebarVirtualRowByKey(currentSidebar, anchorKey)
      if (currentAnchor) {
        const delta = currentAnchor.getBoundingClientRect().top - desiredTop
        supersedeVirtualizedScrollAnchorRestore(
          currentSidebar,
          Math.abs(delta) > 1 ? currentSidebar.scrollTop + delta : undefined
        )
        if (Math.abs(delta) > 1) {
          currentSidebar.scrollTop += delta
          stableFrames = 0
        } else {
          stableFrames += 1
        }
      } else {
        const target = Math.max(
          0,
          previousScrollTop + currentSidebar.scrollHeight - previousScrollHeight
        )
        supersedeVirtualizedScrollAnchorRestore(currentSidebar, target)
        currentSidebar.scrollTop = target
        stableFrames = 0
      }
      attempts += 1
      if (
        shouldContinueDeleteSiblingPositionRestore({
          attempts,
          stableFrames
        })
      ) {
        window.requestAnimationFrame(restore)
      } else {
        requestVirtualizedScrollAnchorRecord(currentSidebar)
      }
    }
    restore()
  }
}

/** The status every context worktree shares, or '' when they differ or there are none. */
export function getSharedWorkspaceStatus(
  worktrees: readonly Worktree[],
  statusesFor: (worktree: Worktree) => readonly WorkspaceStatusDefinition[]
): WorkspaceStatus {
  const [first, ...rest] = worktrees
  if (!first) {
    return ''
  }
  const status = getWorkspaceStatus(first, statusesFor(first))
  return rest.every((item) => getWorkspaceStatus(item, statusesFor(item)) === status) ? status : ''
}

export type WorkspaceStatusAssignmentPlan =
  | { readonly kind: 'board-sync'; readonly worktreeIds: readonly string[] }
  | { readonly kind: 'local-only'; readonly localWriteIds: readonly string[] }

// Board callbacks own local-first/provider sync; otherwise write only changed statuses locally.
export function planWorkspaceStatusAssignment(
  worktrees: readonly Worktree[],
  status: WorkspaceStatus,
  statusesFor: (worktree: Worktree) => readonly WorkspaceStatusDefinition[],
  boardSyncEnabled: boolean
): WorkspaceStatusAssignmentPlan {
  if (boardSyncEnabled) {
    return { kind: 'board-sync', worktreeIds: worktrees.map((item) => item.id) }
  }
  const localWriteIds = worktrees
    .filter((item) => getWorkspaceStatus(item, statusesFor(item)) !== status)
    .map((item) => item.id)
  return { kind: 'local-only', localWriteIds }
}
