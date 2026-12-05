import React, {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  moveFocusOutOfPluginFrames,
  refuseFocusWhile
} from '../plugins/frames/plugin-frame-element'
import { PluginFrameWorkspaceIdContext } from '../plugins/frames/plugin-frame-workspace-id'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { pluginPanelTabWorkspaceId } from './plugin-panel-tab-workspace-id'
import {
  evictHiddenPluginPanelTabPage,
  loadsPluginPanelTabPage,
  nextPluginPanelTabPageExpiry,
  NO_PLUGIN_PANEL_TAB_PAGES,
  reconcilePluginPanelTabPages,
  type PluginPanelTabPages,
  type PluginPanelTabVisibility
} from './plugin-panel-tab-retention'

const PluginPanel = lazy(() => import('../right-sidebar/plugin-panels/PluginPanel'))

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

// Why monotonic: a wall clock stepped back would keep a hidden page past its time-to-live.
const monotonicNow = (): number => performance.now()

type PluginPanelTabSlotProps = {
  tab: Tab
  /** Whether the panel's manifest scopes it to its workspace; a global panel is told none. */
  workspaceScoped: boolean
  /** The id of the tab's workspace, or null while Orca cannot name it without its path. */
  workspaceId: string | null
  shown: boolean
  /** False once the tab's page is closed while hidden; the slot stays so its place never moves. */
  loaded: boolean
  onFocusOwningGroup: (groupId: string) => void
  onEvict: (tabId: string) => void
}

const PluginPanelTabSlot = memo(function PluginPanelTabSlot({
  tab,
  workspaceScoped,
  workspaceId,
  shown,
  loaded,
  onFocusOwningGroup,
  onEvict
}: PluginPanelTabSlotProps): React.JSX.Element {
  const slotRef = useRef<HTMLDivElement | null>(null)
  const shownRef = useRef(shown)
  // A page is told its workspace once, so one that loaded before the id was known loads again
  // with it. Latched while the panel stays scoped: the id never changes, and a workspace list
  // reload must not reload the page. A panel that becomes global is told none again.
  const [toldWorkspaceId, setToldWorkspaceId] = useState(workspaceScoped ? workspaceId : null)
  const pageWorkspaceId = workspaceScoped ? (workspaceId ?? toldWorkspaceId) : null
  if (pageWorkspaceId !== toldWorkspaceId) {
    setToldWorkspaceId(pageWorkspaceId)
  }
  const focusOwningGroup = useCallback(
    () => onFocusOwningGroup(tab.groupId),
    [onFocusOwningGroup, tab.groupId]
  )
  // Why layout and imperative: focus must leave the frame before it hides, all before paint.
  useLayoutEffect(() => {
    shownRef.current = shown
    const slot = slotRef.current
    if (!slot) {
      return
    }
    if (!shown) {
      moveFocusOutOfPluginFrames(slot)
    }
    slot.inert = !shown
  }, [shown])
  useEffect(() => {
    const slot = slotRef.current
    return slot ? refuseFocusWhile(slot, () => !shownRef.current) : undefined
  }, [])
  const anchorName = tabGroupBodyAnchorName(tab.groupId)
  const style: React.CSSProperties = useMemo(
    () => ({
      position: 'absolute',
      positionAnchor: anchorName,
      top: `anchor(${anchorName} top)`,
      left: `anchor(${anchorName} left)`,
      width: `anchor-size(${anchorName} width)`,
      height: `anchor-size(${anchorName} height)`,
      zIndex: 2,
      // Hides in place: Electron destroys a `<webview>` guest whose element is moved or detached.
      display: shown ? 'flex' : 'none'
    }),
    [anchorName, shown]
  )
  const evict = useCallback(() => onEvict(tab.id), [onEvict, tab.id])
  return (
    <div
      ref={slotRef}
      style={style}
      aria-hidden={shown ? undefined : true}
      className="min-h-0 min-w-0 flex-col overflow-hidden bg-background"
      data-plugin-panel-tab-surface={shown ? tab.entityId : undefined}
      onPointerDownCapture={focusOwningGroup}
      // Why focus too: keyboard focus that enters the panel makes its group the active one.
      onFocusCapture={focusOwningGroup}
    >
      {loaded ? (
        <PluginFrameWorkspaceIdContext.Provider value={pageWorkspaceId}>
          <Suspense fallback={null}>
            <PluginPanel
              key={pageWorkspaceId ?? ''}
              tabKey={tab.entityId}
              visible={shown}
              onEvict={evict}
            />
          </Suspense>
        </PluginFrameWorkspaceIdContext.Provider>
      ) : null}
    </div>
  )
})

/**
 * Draws a workspace's plugin panel tabs over their groups' bodies. One slot per tab, in creation
 * order, so a tab dragged to another place or group keeps its page: only its anchor changes.
 */
const PluginPanelTabOverlayLayer = memo(function PluginPanelTabOverlayLayer({
  worktreeId,
  isWorktreeActive
}: {
  worktreeId: string
  isWorktreeActive: boolean
}): React.JSX.Element {
  const { unifiedTabs, groups } = useAppStore(
    useShallow((state) => ({
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS
    }))
  )
  const focusGroup = useAppStore((state) => state.focusGroup)
  const focusOwningGroup = useCallback(
    (groupId: string) => focusGroup(worktreeId, groupId),
    [focusGroup, worktreeId]
  )
  const panels = usePluginPanels()
  const identityKey = useAppStore(
    (state) => findWorktreeById(state, worktreeId)?.identity?.key ?? null
  )
  // Decided by the tab's own workspace, never by the focused one, so it holds while another is in front.
  const workspaceId = useMemo(
    () => pluginPanelTabWorkspaceId(worktreeId, identityKey),
    [identityKey, worktreeId]
  )
  const workspaceScopedKeys = useMemo(
    () =>
      new Set<string>(
        panels.filter((panel) => panel.scope === 'workspace').map((panel) => panel.tabKey)
      ),
    [panels]
  )

  const panelTabs = useMemo(
    () =>
      unifiedTabs
        .filter((tab) => tab.contentType === 'plugin-panel')
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    [unifiedTabs]
  )
  const visibility = useMemo<PluginPanelTabVisibility[]>(() => {
    const activeTabIdByGroup = new Map(groups.map((group) => [group.id, group.activeTabId]))
    const retainableKeys = new Set<string>(
      panels.filter((panel) => panel.retainWhenHidden === true).map((panel) => panel.tabKey)
    )
    return panelTabs.map((tab) => ({
      tabId: tab.id,
      shown: isWorktreeActive && activeTabIdByGroup.get(tab.groupId) === tab.id,
      // Why only in the shown workspace: a panel has one page per window, and another workspace
      // may show the same panel.
      retainable: isWorktreeActive && retainableKeys.has(tab.entityId)
    }))
  }, [groups, isWorktreeActive, panelTabs, panels])

  const [pages, setPages] = useState<PluginPanelTabPages>(NO_PLUGIN_PANEL_TAB_PAGES)
  // Bumped each time the expiry timer fires, so the timer always rearms for whatever is left.
  const [expiryChecks, setExpiryChecks] = useState(0)

  // Why layout: a newly hidden tab must be stamped (and the cap applied) before paint.
  useLayoutEffect(() => {
    setPages((previous) => reconcilePluginPanelTabPages(previous, visibility, monotonicNow()))
  }, [visibility])

  useEffect(() => {
    const expiresAt = nextPluginPanelTabPageExpiry(pages)
    if (expiresAt === null) {
      return
    }
    const timer = setTimeout(
      () => {
        setPages((previous) => reconcilePluginPanelTabPages(previous, visibility, monotonicNow()))
        // A timer can fire before the clock reaches the deadline, leaving the state unchanged.
        setExpiryChecks((checks) => checks + 1)
      },
      Math.max(0, expiresAt - monotonicNow())
    )
    return () => clearTimeout(timer)
  }, [expiryChecks, pages, visibility])

  const onEvict = useCallback(
    (tabId: string) => setPages((previous) => evictHiddenPluginPanelTabPage(previous, tabId)),
    []
  )

  return (
    <>
      {panelTabs.map((tab, index) => {
        const tabVisibility = visibility[index]!
        return (
          <PluginPanelTabSlot
            key={tab.id}
            tab={tab}
            workspaceScoped={workspaceScopedKeys.has(tab.entityId)}
            workspaceId={workspaceId}
            shown={tabVisibility.shown}
            loaded={loadsPluginPanelTabPage(pages, tabVisibility)}
            onFocusOwningGroup={focusOwningGroup}
            onEvict={onEvict}
          />
        )
      })}
    </>
  )
})

export default PluginPanelTabOverlayLayer
