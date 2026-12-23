import { memo, useCallback, useEffect, useMemo } from 'react'
import {
  listBrowserPageViewportIdsInSlot,
  registerBrowserOverlaySlotViewport
} from '../host-guest/viewport/browser-page-viewport'
import { replacePersistentWebview } from '../host-guest/browser-webview-disposal'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import BrowserPane from './browser-workspace-pane'
import { DeferredBrowserContent } from './DeferredBrowserContent'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { tabGroupBodyAnchorName } from '../../tab-group/retained-pane/tab-group-body-anchor'
import { useTabGroupOverlayFrame } from '../../tab-group/retained-pane/use-tab-group-overlay-frame'
import { PaneCard } from '../../tab-group/panel/PaneCard'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { useBrowserGuestPaintRetention } from '../host-guest/retention/browser-guest-paint-retention'
import {
  isClientHostedBrowserRowSelectionLive,
  useClientHostedBrowserRowSelection,
  useClientHostedBrowserRows
} from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { ClientHostedBrowserHostRowPane } from './client-hosted/client-hosted-browser-host-row-pane'
import { useViewedTeammateName } from '@/components/bots/people/use-viewed-teammate-name'
import { useAnyBrowserPageMountAdmission } from '../host-guest/retention/browser-page-mount-admission'
import { BrowserExtensionSidePanelDock } from '../extension-side-panel/BrowserExtensionSidePanelDock'
import { useIsPreviewFullscreenSurface } from '@/components/editor/panel/use-preview-fullscreen'
import { appStoreActions } from '@/store/actions'

// Why: Electron <webview> destroys its guest on DOM reparent, so BrowserPanes render at worktree level and moving a tab between groups only swaps the overlay's CSS position-anchor.

type BrowserOverlayAssignment = {
  groupId: string
  isActiveInGroup: boolean
}

const EMPTY_BROWSER_TABS: readonly BrowserWorkspace[] = []
const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

type BrowserOverlaySlotProps = {
  worktreeId: string
  browserTab: BrowserWorkspace
  isWorktreeActive: boolean
  // Why: undefined = orphan tab (in browserTabs but not referenced by any group's unified-tab list); the fallback branch keeps these hidden.
  groupId: string | undefined
  isActive: boolean
  // Why: the overlay sits outside its group's DOM, so it mirrors the group's unfocused mark for the strip-tinted toolbar.
  unfocusedSplitGroup: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  // Why: overlay is a sibling of the group layout, so pane focus doesn't bubble to TabGroupPanel; re-sync it here or split-view clicks leave activeGroupIdByWorktree stale.
  onFocusOwningGroup: ((groupId: string) => void) | undefined
}

// Why: memoize each slot so unrelated worktree mutations don't cascade a re-render into every BrowserPane subtree.
const BrowserOverlaySlot = memo(function BrowserOverlaySlot({
  worktreeId,
  browserTab,
  isWorktreeActive,
  groupId,
  isActive,
  unfocusedSplitGroup,
  chromeShortcutScope,
  onFocusOwningGroup
}: BrowserOverlaySlotProps): React.JSX.Element {
  const paneFrame = useTabGroupOverlayFrame(worktreeId)
  // Why: persistent page viewports (webview guests) live under this root so they survive BrowserPane chrome unmounts without reparenting.
  const setSlotViewportRef = useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        const strandedPageIds = listBrowserPageViewportIdsInSlot(browserTab.id)
        registerBrowserOverlaySlotViewport(browserTab.id, null)
        // Slot unmount detaches and destroys its webviews; clear renderer registries and old main guest binding.
        for (const pageId of strandedPageIds) {
          void replacePersistentWebview(pageId)
        }
        return
      }
      registerBrowserOverlaySlotViewport(browserTab.id, node)
    },
    [browserTab.id]
  )
  const anchorName = groupId !== undefined ? tabGroupBodyAnchorName(groupId) : undefined
  const browserPageIds =
    browserTab.pageIds && browserTab.pageIds.length > 0
      ? browserTab.pageIds
      : [browserTab.activePageId ?? browserTab.id]
  const needsGuestPaint = useBrowserGuestPaintRetention(browserPageIds)
  const isMountAdmitted = useAnyBrowserPageMountAdmission(browserPageIds)
  const isPaintable = isActive || needsGuestPaint || isMountAdmitted
  const activePageId = browserTab.activePageId ?? browserTab.id
  const isPreviewFullscreen = useIsPreviewFullscreenSurface(
    isActive ? `doc-preview:${activePageId}` : null
  )
  // Anchor changes move tabs without reparenting guests; unassigned orphans stay hidden.
  const style: React.CSSProperties = useMemo(
    () =>
      isPreviewFullscreen
        ? {
            position: 'fixed',
            inset: 0,
            width: '100vw',
            height: '100vh',
            zIndex: 48,
            display: 'flex',
            pointerEvents: 'auto',
            opacity: 1
          }
        : anchorName
          ? {
              position: 'absolute',
              positionAnchor: anchorName,
              top: `anchor(${anchorName} top)`,
              left: `anchor(${anchorName} left)`,
              width: `anchor-size(${anchorName} width)`,
              height: `anchor-size(${anchorName} height)`,
              display: isPaintable ? 'flex' : 'none',
              pointerEvents: isActive ? 'auto' : 'none',
              opacity: isActive ? 1 : 0
            }
          : {
              position: 'absolute',
              top: 0,
              left: 0,
              width: 0,
              height: 0,
              display: 'none',
              pointerEvents: 'none'
            },
    [anchorName, isActive, isPaintable, isPreviewFullscreen]
  )
  // Portaled content still bubbles React focus here, so an inert hidden slot must not claim its group.
  const handleFocus = useCallback(() => {
    if (isActive && groupId !== undefined && onFocusOwningGroup) {
      onFocusOwningGroup(groupId)
    }
  }, [groupId, isActive, onFocusOwningGroup])

  return (
    <div
      style={style}
      // Clip without scrolling: a squeezed toolbar must neither cover the divider nor slide when a hidden control takes focus.
      className="relative flex min-h-0 flex-1 flex-col overflow-clip"
      data-browser-overlay-tab-id={browserTab.id}
      data-preview-fullscreen={isPreviewFullscreen ? 'true' : undefined}
      data-window-controls-inset={isPreviewFullscreen ? '' : undefined}
      data-unfocused-split-group={unfocusedSplitGroup ? '' : undefined}
      {...paneFrame}
      inert={!isActive}
      aria-hidden={!isActive}
      onPointerDown={handleFocus}
      onFocusCapture={handleFocus}
    >
      <PaneCard clip="clip" surfaceClassName="bg-background">
        <div ref={setSlotViewportRef} className="absolute inset-0 flex min-h-0 flex-col" />
        <BrowserExtensionSidePanelDock workspace={browserTab} isPaintable={isPaintable} />
        <DeferredBrowserContent mountEligible={isPaintable} retainMounted={isWorktreeActive}>
          <BrowserPane
            browserTab={browserTab}
            isWorktreeActive={isWorktreeActive}
            isActive={isActive}
            chromeShortcutScope={chromeShortcutScope}
          />
        </DeferredBrowserContent>
      </PaneCard>
    </div>
  )
})

// Memoize the layer against unrelated parent props; focused-split state comes from its own selector.
const BrowserPaneOverlayLayer = memo(function BrowserPaneOverlayLayer({
  worktreeId,
  isWorktreeActive
}: {
  worktreeId: string
  isWorktreeActive: boolean
}): React.JSX.Element {
  const { browserTabs, unifiedTabs, groups, focusedGroupId } = useAppStoreFields(
    [
      'browserTabsByWorktree',
      'unifiedTabsByWorktree',
      'groupsByWorktree',
      'activeGroupIdByWorktree'
    ],
    useShallow((state) => ({
      browserTabs: state.browserTabsByWorktree[worktreeId] ?? EMPTY_BROWSER_TABS,
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
      // Why: the focused split within this worktree; gates the browser Find shortcut so a focused terminal in the same split keeps Cmd/Ctrl+F (#11348).
      focusedGroupId: state.activeGroupIdByWorktree[worktreeId]
    }))
  )
  const focusGroup = appStoreActions.focusGroup
  const isFloatingWorkspace = isFloatingWorkspaceId(worktreeId)
  const knownFocusedGroupId = useMemo(
    () =>
      focusedGroupId !== undefined && groups.some((group) => group.id === focusedGroupId)
        ? focusedGroupId
        : undefined,
    [focusedGroupId, groups]
  )

  // Why: stable identity so BrowserOverlaySlot's memo holds; groupId is passed at call time so one callback serves every slot.
  const focusOwningGroup = useCallback(
    (groupId: string) => focusGroup(worktreeId, groupId),
    [focusGroup, worktreeId]
  )

  // Why: build this lookup outside the zustand selector — a fresh object inside it would break useShallow equality and re-render on every unrelated mutation.
  const groupActiveTabById = useMemo(() => {
    const lookup: Record<string, string | null | undefined> = {}
    for (const group of groups) {
      lookup[group.id] = group.activeTabId
    }
    return lookup
  }, [groups])

  // Transient mid-move tabs may have no owning group; keep them as hidden orphans.
  const assignments = useMemo(() => {
    const entries = new Map<string, BrowserOverlayAssignment>()
    for (const tab of unifiedTabs) {
      if (tab.contentType !== 'browser') {
        continue
      }
      entries.set(tab.entityId, {
        groupId: tab.groupId,
        isActiveInGroup: groupActiveTabById[tab.groupId] === tab.id
      })
    }
    return entries
  }, [groupActiveTabById, unifiedTabs])

  // Why: a click into a page is a press in another WebContents; the slot's own pointer and focus
  // handlers never see it, so its split stayed inactive (#22144). Main reports the press instead.
  useEffect(() => {
    if (!isWorktreeActive) {
      return
    }
    return window.api.ui.onBrowserPagePointerDown(({ browserPageId }) => {
      const state = useAppStore.getState()
      const owner = resolveBrowserWorkspaceOwner(state, browserPageId, worktreeId)
      const groupId = owner
        ? state.unifiedTabsByWorktree[worktreeId]?.find(
            (tab) => tab.contentType === 'browser' && tab.entityId === owner.workspaceId
          )?.groupId
        : undefined
      if (groupId) {
        focusOwningGroup(groupId)
      }
    })
  }, [focusOwningGroup, isWorktreeActive, worktreeId])

  return (
    <>
      {browserTabs.map((browserTab) => {
        const assignment = assignments.get(browserTab.id)
        const isActive = Boolean(isWorktreeActive && assignment && assignment.isActiveInGroup)
        const inFocusedGroup =
          knownFocusedGroupId !== undefined && assignment?.groupId === knownFocusedGroupId
        const chromeShortcutScope: BrowserChromeShortcutScope = !isActive
          ? 'inactive'
          : // Why: 'focused' means the main window's focused split, so a floating browser answers only its own chords.
            isFloatingWorkspace
            ? inFocusedGroup
              ? 'owned-target-focused'
              : 'owned-target'
            : knownFocusedGroupId === undefined
              ? 'owned-target'
              : inFocusedGroup
                ? 'focused'
                : 'inactive'
        return (
          <BrowserOverlaySlot
            key={browserTab.id}
            worktreeId={worktreeId}
            browserTab={browserTab}
            isWorktreeActive={isWorktreeActive}
            groupId={assignment?.groupId}
            isActive={isActive}
            unfocusedSplitGroup={groups.length > 1 && !inFocusedGroup}
            chromeShortcutScope={chromeShortcutScope}
            onFocusOwningGroup={focusOwningGroup}
          />
        )
      })}
      {/* Render last so this tabless placeholder paints above the group’s unchanged active guest. */}
      <ClientHostedBrowserRowOverlaySlot
        worktreeId={worktreeId}
        groups={groups}
        isWorktreeActive={isWorktreeActive}
        focusedGroupId={knownFocusedGroupId}
      />
    </>
  )
})

function ClientHostedBrowserRowOverlaySlot({
  worktreeId,
  groups,
  isWorktreeActive,
  focusedGroupId
}: {
  worktreeId: string
  groups: readonly TabGroup[]
  isWorktreeActive: boolean
  focusedGroupId: string | undefined
}): React.JSX.Element | null {
  const rows = useClientHostedBrowserRows(worktreeId)
  const selection = useClientHostedBrowserRowSelection()
  const teammateName = useViewedTeammateName(worktreeId)
  const liveSelection =
    selection?.worktreeId === worktreeId && isClientHostedBrowserRowSelectionLive(selection, groups)
      ? selection
      : null
  const paneFrame = useTabGroupOverlayFrame(worktreeId)
  const selectedRow = liveSelection
    ? rows.find((row) => row.browserPageId === liveSelection.browserPageId)
    : undefined
  const anchorName =
    selectedRow && liveSelection ? tabGroupBodyAnchorName(liveSelection.groupId) : undefined
  const style = useMemo<React.CSSProperties | null>(
    () =>
      anchorName
        ? {
            position: 'absolute',
            positionAnchor: anchorName,
            top: `anchor(${anchorName} top)`,
            left: `anchor(${anchorName} left)`,
            width: `anchor-size(${anchorName} width)`,
            height: `anchor-size(${anchorName} height)`
          }
        : null,
    [anchorName]
  )
  if (!selectedRow || !style || !isWorktreeActive) {
    return null
  }
  return (
    <div
      style={style}
      className="flex min-h-0 flex-col overflow-clip"
      data-client-hosted-browser-host-row-pane={selectedRow.browserPageId}
      data-unfocused-split-group={
        groups.length > 1 && liveSelection?.groupId !== focusedGroupId ? '' : undefined
      }
      {...paneFrame}
    >
      <PaneCard clip="clip" surfaceClassName="bg-background">
        <ClientHostedBrowserHostRowPane
          row={selectedRow}
          {...(teammateName === null ? {} : { teammate: { name: teammateName } })}
        />
      </PaneCard>
    </div>
  )
}

export const RetainedBrowserPaneOverlayLayer = memo(function RetainedBrowserPaneOverlayLayer({
  worktreeId,
  isWorktreeActive,
  mountEligible
}: {
  worktreeId: string
  isWorktreeActive: boolean
  mountEligible: boolean
}): React.JSX.Element | null {
  return (
    <DeferredBrowserContent mountEligible={mountEligible}>
      <BrowserPaneOverlayLayer worktreeId={worktreeId} isWorktreeActive={isWorktreeActive} />
    </DeferredBrowserContent>
  )
})

export default BrowserPaneOverlayLayer
