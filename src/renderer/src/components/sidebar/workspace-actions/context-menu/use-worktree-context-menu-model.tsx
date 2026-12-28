import { sidebarRepos } from '#shared/project/groups/project-group-membership-overrides'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { useContextWorkspaceStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { useWorktreeMenuData } from './use-worktree-menu-data'
import { useMenuLineageParent } from './use-menu-lineage-parent'
import {
  hasSleepableWorkspaceActivity,
  useWorkspaceLineageMenuActions
} from './workspace-lineage-menu-actions'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import {
  getSharedWorkspaceStatus,
  isContextWorktreeDeletable,
  shouldRemoveProjectFromContextMenu
} from './worktree-context-menu-policy'
import {
  type OpenedWorktreeDeleteTarget,
  useWorktreeContextMenuCommands
} from './use-worktree-context-menu-commands'
import {
  useWorktreeParentPickerTransition,
  type PendingParentPicker
} from '../parenting/use-worktree-parent-picker-transition'
import { useWorktreeContextMenuSecondaryActions } from './use-worktree-context-menu-secondary-actions'
import type { MenuAnchorPoint } from '@/components/ui/dropdown-menu-point-anchor'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { getWorktreeContextMenuBatchLabels } from './workspace-batch-action-labels'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const EMPTY_WORKSPACE_STATUSES: readonly WorkspaceStatusDefinition[] = []

export type WorktreeContextMenuProps = {
  worktree: Worktree
  children: React.ReactNode
  contentClassName?: string
  selectedWorktrees?: readonly Worktree[]
  onContextMenuSelect?: (event: React.MouseEvent<HTMLElement>) => readonly Worktree[]
  onAssignWorkspaceStatus?: (worktreeKeys: readonly string[], status: string) => void
  onOpenChange?: (open: boolean) => void
  onLifecycleComplete?: () => void
  /** The row stands for a workspace open in another window: alone, its menu only shows it or brings it back. */
  windowMarker?: boolean
}

export function useWorktreeContextMenuModel({
  worktree,
  children,
  contentClassName,
  selectedWorktrees,
  onContextMenuSelect,
  onAssignWorkspaceStatus,
  onOpenChange,
  onLifecycleComplete
}: WorktreeContextMenuProps) {
  const t = useTranslate()
  const defaultSelectedWorktrees = useMemo(() => [worktree], [worktree])
  const effectiveSelectedWorktrees = selectedWorktrees ?? defaultSelectedWorktrees
  const updateWorktreeMeta = appStoreActions.updateWorktreeMeta
  const setWorkspaceUnreadByUser = appStoreActions.setWorkspaceUnreadByUser
  const setWorktreesPinnedAndReveal = appStoreActions.setWorktreesPinnedAndReveal
  const openModal = appStoreActions.openModal
  const projectGroups = useAppStoreKey('projectGroups')
  const createProjectGroup = appStoreActions.createProjectGroup
  const moveProjectToGroup = appStoreActions.moveProjectToGroup
  const nativeRepo = useAppStoreKey('repos', (repos) => findRepoOfTwinSafeWorktree(repos, worktree))
  const projectGroupMembershipOverrides = useAppStoreKey('projectGroupMembershipOverrides')
  const repo = useMemo(
    () =>
      nativeRepo && projectGroupMembershipOverrides?.length
        ? sidebarRepos({ repos: [nativeRepo], projectGroups, projectGroupMembershipOverrides })[0]
        : nativeRepo,
    [nativeRepo, projectGroups, projectGroupMembershipOverrides]
  )
  const deleteState = useAppStoreKey('deleteStateByWorktreeId', (states) =>
    getDeleteStateForWorktreeHost(worktree, states)
  )
  // Delete stays tied to the checkout that opened the menu, including after a same-key replacement.
  const [openedDeleteTarget, setOpenedDeleteTarget] = useState<OpenedWorktreeDeleteTarget | null>(
    null
  )
  const menuOpen = openedDeleteTarget !== null
  // Capture Option/Alt at menu open so Developer visibility cannot move items under the pointer.
  const [developerMenuRevealed, setDeveloperMenuRevealed] = useState(false)
  const [menuPoint, setMenuPoint] = useState<MenuAnchorPoint>({ x: 0, y: 0 })
  const [contextWorktrees, setContextWorktrees] = useState<readonly Worktree[]>(
    effectiveSelectedWorktrees
  )
  const [createGroupDialogOpen, setCreateGroupDialogOpen] = useState(false)
  const createGroupDialogActiveRef = useRef(false)
  const [parentPicker, setParentPicker] = useState<PendingParentPicker | null>(null)
  const [parentPickerOpen, setParentPickerOpen] = useState(false)
  const pendingParentPickerRef = useRef<PendingParentPicker | null>(null)
  const parentPickerFallbackTimerRef = useRef<number | null>(null)
  const parentPickerUnmountTimerRef = useRef<number | null>(null)
  const lifecycleStartedRef = useRef(false)
  const isDeleting = deleteState?.isDeleting ?? false
  const menuData = useWorktreeMenuData(menuOpen, worktree)
  const {
    repoMap,
    allWorktrees,
    worktreeLineageById,
    tabsByWorktree,
    ptyIdsByTabId,
    browserTabsByWorktree,
    unifiedTabsByWorktree,
    agentStatusByPaneKey,
    structuredChatSleptAtByPaneKey,
    deleteStateByWorktreeId
  } = menuData
  const showsUnread = menuOpen ? menuData.showsUnread : worktree.isUnread
  const updateWorktreeLineage = appStoreActions.updateWorktreeLineage
  const scopeRef = useRef<HTMLDivElement>(null)
  const contextMenuOpenedAtRef = useRef<number | null>(null)
  const activeContextWorktrees = menuOpen ? contextWorktrees : effectiveSelectedWorktrees
  const statusAssignableWorktrees = useMemo(
    () => activeContextWorktrees.filter((item) => !isThreadHomeWorktree(item)),
    [activeContextWorktrees]
  )
  const { workspaceStatuses: rawWorkspaceStatuses, statusesForWorktree } =
    useContextWorkspaceStatuses(statusAssignableWorktrees)
  const workspaceStatuses =
    statusAssignableWorktrees.length > 0 ? rawWorkspaceStatuses : EMPTY_WORKSPACE_STATUSES
  const isMultiContext = activeContextWorktrees.length > 1
  const workspaceScope = parseWorkspaceKey(worktree.id)
  const folderWorkspaceId =
    workspaceScope?.type === 'folder' ? workspaceScope.folderWorkspaceId : null
  const sleepActivity = useMemo(
    () => ({
      tabsByWorktree,
      ptyIdsByTabId,
      browserTabsByWorktree,
      unifiedTabsByWorktree,
      agentStatusByPaneKey,
      structuredChatSleptAtByPaneKey
    }),
    [
      agentStatusByPaneKey,
      browserTabsByWorktree,
      structuredChatSleptAtByPaneKey,
      ptyIdsByTabId,
      tabsByWorktree,
      unifiedTabsByWorktree
    ]
  )
  const sleepableWorktrees = useMemo(
    () =>
      activeContextWorktrees.filter((item) =>
        hasSleepableWorkspaceActivity(item.id, sleepActivity)
      ),
    [activeContextWorktrees, sleepActivity]
  )
  const lineageMenuActions = useWorkspaceLineageMenuActions({
    enabled: menuOpen && !isMultiContext,
    parent: worktree,
    worktrees: allWorktrees,
    lineageById: worktreeLineageById,
    activity: sleepActivity
  })
  const lineageDescendantCount = lineageMenuActions.descendants.length
  const subtreeSleepableWorktrees = lineageMenuActions.sleepableTargets
  const deletingContext = useMemo(
    () =>
      activeContextWorktrees.some(
        (item) => getDeleteStateForWorktreeHost(item, deleteStateByWorktreeId)?.isDeleting
      ),
    [activeContextWorktrees, deleteStateByWorktreeId]
  )
  const deletingSubtree = lineageMenuActions.targets.some(
    (item) => getDeleteStateForWorktreeHost(item, deleteStateByWorktreeId)?.isDeleting
  )
  const contextDeletePending = isMultiContext ? deletingContext : deletingSubtree
  const contextWorkspaceStatus = useMemo(
    () => getSharedWorkspaceStatus(statusAssignableWorktrees, statusesForWorktree),
    [statusAssignableWorktrees, statusesForWorktree]
  )
  const batchDeleteWorktrees = useMemo(
    () =>
      activeContextWorktrees.filter((item) => {
        const itemRepo = repoMap.get(item.repoId)
        return isContextWorktreeDeletable(item, itemRepo)
      }),
    [activeContextWorktrees, repoMap]
  )
  const removesProject = shouldRemoveProjectFromContextMenu(repo, worktree)
  const { sleepLabel, deleteLabel } = getWorktreeContextMenuBatchLabels(
    {
      isMultiContext,
      sleepableCount: sleepableWorktrees.length,
      deletableCount: batchDeleteWorktrees.length
    },
    t
  )
  const {
    hasParentLink,
    hasAnyContextLineage,
    cyclicLineageIds,
    validParent,
    eligibleParentCount
  } = useMenuLineageParent({
    menuOpen,
    worktree,
    activeContextWorktrees,
    data: menuData
  })
  const validParentWorktreeId = validParent?.id ?? null

  const setMenuOpenState = useCallback(
    (open: boolean) => {
      setOpenedDeleteTarget(
        open
          ? {
              worktree: {
                id: worktree.id,
                instanceId: worktree.instanceId,
                hostId: worktree.hostId,
                runtimeOwnerEnvironmentId: worktree.runtimeOwnerEnvironmentId
              },
              folderWorkspaceId
            }
          : null
      )
      if (!open) {
        // Why: the reveal is per-open, so a later plain right-click can't inherit it.
        setDeveloperMenuRevealed(false)
      }
      onOpenChange?.(open)
    },
    [
      folderWorkspaceId,
      onOpenChange,
      worktree.hostId,
      worktree.id,
      worktree.instanceId,
      worktree.runtimeOwnerEnvironmentId
    ]
  )

  useEffect(() => {
    if (!onLifecycleComplete) {
      return
    }
    if (menuOpen) {
      lifecycleStartedRef.current = true
    }
    if (
      !lifecycleStartedRef.current ||
      menuOpen ||
      createGroupDialogOpen ||
      createGroupDialogActiveRef.current ||
      parentPicker !== null ||
      pendingParentPickerRef.current !== null
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      if (createGroupDialogActiveRef.current || pendingParentPickerRef.current !== null) {
        return
      }
      lifecycleStartedRef.current = false
      onLifecycleComplete?.()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [createGroupDialogOpen, menuOpen, onLifecycleComplete, parentPicker])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpenState(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen, setMenuOpenState])

  useEffect(
    () => () => {
      window.clearTimeout(parentPickerFallbackTimerRef.current ?? undefined)
      window.clearTimeout(parentPickerUnmountTimerRef.current ?? undefined)
    },
    []
  )

  const commands = useWorktreeContextMenuCommands({
    getState: useAppStore.getState,
    activeContextWorktrees,
    batchDeleteWorktrees,
    createGroupDialogActiveRef,
    createProjectGroup,
    folderWorkspaceId,
    isMultiContext,
    moveProjectToGroup,
    onAssignWorkspaceStatus,
    openedDeleteTarget,
    openModal,
    repo,
    scopeRef,
    setCreateGroupDialogOpen,
    setMenuOpenState,
    setWorkspaceUnreadByUser,
    setWorktreesPinnedAndReveal,
    showsUnread,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    statusesForWorktree,
    updateWorktreeMeta,
    validParent,
    worktree
  })
  const { handleOpenParentPicker, handleParentPickerOpenChange, openPendingParentPicker } =
    useWorktreeParentPickerTransition({
      fallbackTimerRef: parentPickerFallbackTimerRef,
      pendingRef: pendingParentPickerRef,
      scopeRef,
      setMenuOpenState,
      setParentPicker,
      setParentPickerOpen,
      unmountTimerRef: parentPickerUnmountTimerRef,
      worktree
    })
  const { handleRemoveParentLink, suppressOpeningPointerEvent } =
    useWorktreeContextMenuSecondaryActions({
      activeContextWorktrees,
      contextMenuOpenedAtRef,
      updateWorktreeLineage
    })

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      // Suppress Radix focus restoration to a hidden trigger that can scroll the virtual list after Sleep/Delete.
      event.preventDefault()
      if (pendingParentPickerRef.current) {
        window.setTimeout(openPendingParentPicker, 0)
        return
      }
      const sidebar = scopeRef.current?.closest('[data-worktree-sidebar]')
      if (!(sidebar instanceof HTMLElement)) {
        return
      }
      const active = sidebar.ownerDocument.activeElement
      // Why: an outside click, or a dialog opened by an item, already owns focus (#46550).
      if (active && active !== sidebar.ownerDocument.body && !sidebar.contains(active)) {
        return
      }
      sidebar.focus({ preventScroll: true })
    },
    [openPendingParentPicker]
  )

  return {
    ...commands,
    showsUnread,
    activeContextWorktrees,
    batchDeleteWorktrees,
    browserTabsByWorktree,
    children,
    contentClassName,
    contextDeletePending,
    contextMenuOpenedAtRef,
    contextWorkspaceStatus,
    createGroupDialogOpen,
    cyclicLineageIds,
    deleteLabel,
    deletingContext,
    deletingSubtree,
    developerMenuRevealed,
    eligibleParentCount,
    effectiveSelectedWorktrees,
    folderWorkspaceId,
    handleCloseAutoFocus,
    handleOpenParentPicker,
    handleParentPickerOpenChange,
    handleRemoveParentLink,
    hasAnyContextLineage,
    hasParentLink,
    isDeleting,
    isMultiContext,
    lineageDescendantCount,
    menuOpen,
    menuPoint,
    onContextMenuSelect,
    parentPicker,
    parentPickerOpen,
    projectGroups,
    ptyIdsByTabId,
    removesProject,
    repo,
    scopeRef,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint,
    sleepLabel,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    suppressOpeningPointerEvent,
    tabsByWorktree,
    validParentWorktreeId,
    worktree,
    workspaceStatuses
  }
}

export type WorktreeContextMenuModel = ReturnType<typeof useWorktreeContextMenuModel>
