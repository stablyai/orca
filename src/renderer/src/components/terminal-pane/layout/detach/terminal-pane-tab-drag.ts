import type {
  PaneExternalDrag,
  PaneExternalDropTarget
} from '@/lib/pane-manager/pane-manager-types'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { moveTabToGroup } from '@/components/tab-bar/pane-actions/tab-move-to-pane-column'
import { useAppStore } from '@/store/index'
import { findMovableTabOrGroup } from '@/components/tab-bar/pane-actions/tab-window-menu-model'
import { dropOnOtherWindow } from '@/components/tab-group/drag/tab-window-drop'
import {
  createWindowDropHighlightTracker,
  isOutsideDropWindow
} from '@/lib/workspace/ownership/window-drop'
import { windowDropLabel } from '@/lib/workspace/ownership/window-drop-label'
import {
  moveTabToWorkspace,
  sayOtherHost,
  workspaceTabCanLeave
} from '@/lib/workspace/tab-moves/move-tab-to-workspace'
import {
  clearTabSpot,
  endTabSpot,
  followTabSpot
} from '@/components/tab-group/drag/tab-spot-tracker'
import { keepHeldWorkspace } from '@/components/tab-group/drag/workspace-hold-preview'
import type {
  TabWorkspaceSpot,
  WindowDropTab
} from '#shared/window-ownership/window-ownership-contracts'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { holdTerminalPaneMount } from '../split/terminal-pane-split-request-routing'
import { moveTerminalPaneToTab } from './move-terminal-pane-to-tab'
import { terminalPaneDropPlacement } from './terminal-pane-drop-placement'
import { createPaneTabPreview } from './terminal-pane-tab-preview'
import { resolveTerminalTabStripDropTarget } from './terminal-tab-strip-drop-target'
import { undoPaneDetach } from './undo-pane-detach'

function moveSinglePaneTab(source: Tab, group: TabGroup, index: number): void {
  const { worktreeId, id: tabId } = source
  if (source.groupId !== group.id) {
    moveTabToGroup({ worktreeId, unifiedTabId: tabId, groupId: group.id, index })
    return
  }
  const from = group.tabOrder.indexOf(tabId)
  if (from === -1 || from === index || from + 1 === index) {
    return
  }
  const tabOrder = group.tabOrder.filter((id) => id !== tabId)
  tabOrder.splice(index > from ? index - 1 : index, 0, tabId)
  reorderTabInGroup(worktreeId, { kind: 'reorder', tabId, groupId: group.id, tabOrder })
}

export function beginTerminalPaneTabDrag(args: {
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string | null
  stillAttached: () => boolean
  refresh: () => void
  detach: (groupId: string, index: number) => void
  detachToOwnTab: (groupId: string) => Promise<string | null>
}): PaneExternalDrag {
  const { worktreeId, tabId, leafId, ptyId } = args
  const release = holdTerminalPaneMount(tabId, worktreeId)
  const preview = createPaneTabPreview(worktreeId, leafId, args.refresh)
  const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)
  let committed = false
  /** Puts a pane that got its own tab back in its split; null while it has none. */
  let putBack: (() => void) | null = null
  const sourceTab = (): Tab | undefined =>
    useAppStore
      .getState()
      .unifiedTabsByWorktree[worktreeId]?.find(
        (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
      )
  const picked = sourceTab()
  const leaves = picked ? workspaceTabCanLeave(worktreeId, picked.id) : null
  const tracker = createWindowDropHighlightTracker()

  /** A lone pane is its tab; one of several gets a tab of its own first. */
  async function takeTab(): Promise<string | null> {
    const source = sourceTab()
    const root = useAppStore.getState().terminalLayoutsByTabId[tabId]?.root
    if (!source || !root || !args.stillAttached()) {
      return null
    }
    if (root.type === 'leaf') {
      return source.id
    }
    const undo = undoPaneDetach({ source, root, leafId, ptyId, preview })
    const own = await args.detachToOwnTab(source.groupId)
    putBack = own ? () => undo(own) : null
    return own
  }

  async function moveTo(spot: TabWorkspaceSpot): Promise<void> {
    const goBack = keepHeldWorkspace()
    const taken = await takeTab()
    if (!taken || !(await moveTabToWorkspace(worktreeId, taken, spot, false))) {
      goBack()
      putBack?.()
    }
  }

  const describe = (): WindowDropTab | null =>
    leaves && { ...leaves, canMoveToNewWindow: movesToNewWindow(), canChangeWorkspace: true }

  /** The only pane of a tab window is in a window of its own already. */
  function movesToNewWindow(): boolean {
    const source = sourceTab()
    const root = useAppStore.getState().terminalLayoutsByTabId[tabId]?.root
    const movable =
      source &&
      findMovableTabOrGroup({
        scope: 'tab',
        worktreeId,
        groupId: source.groupId,
        tabId: source.id
      })
    return Boolean(movable && (movable.canMoveToNewWindow || root?.type !== 'leaf'))
  }

  function resolve(x: number, y: number): PaneExternalDropTarget | null {
    const hovered = leaves ? followTabSpot(x, y, leaves) : null
    if (hovered) {
      preview.leave()
      return {
        id: `workspace:${hovered.spot?.workspaceKey ?? ''}`,
        rect: DOMRect.fromRect({ x, y }),
        overlayKind: 'elsewhere',
        drop: () => {
          preview.restore()
          if (hovered.spot?.opening) {
            return
          }
          if (hovered.spot) {
            void moveTo(hovered.spot)
          } else {
            sayOtherHost()
          }
        }
      }
    }
    const hit = document.elementFromPoint(x, y)
    if (!hit) {
      return null
    }
    const surface = hit.closest<HTMLElement>('[data-terminal-tab-id]')
    if (surface?.dataset.terminalTabId === tabId) {
      return null
    }
    const strip = hit.closest<HTMLElement>('[data-tab-group-strip-id]')
    const body = hit.closest<HTMLElement>('[data-tab-group-body-id]')
    if (!strip && !surface && !body) {
      return null
    }
    const state = useAppStore.getState()
    const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
    const source = tabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === tabId)
    const layout = state.terminalLayoutsByTabId[tabId]
    if (
      !source ||
      state.activeWorktreeId !== worktreeId ||
      !layout?.root ||
      layout.expandedLeafId ||
      !args.stillAttached()
    ) {
      return null
    }
    const single = layout.root.type === 'leaf'
    if (single && source.isPinned) {
      return null
    }
    const groups = state.groupsByWorktree[worktreeId] ?? []
    let tab: Tab | undefined
    let label: { element: HTMLElement; rect: DOMRect } | undefined
    if (strip) {
      const group = groups.find((g) => g.id === strip.dataset.tabGroupStripId)
      if (!group || strip.dataset.worktreeId !== worktreeId) {
        return null
      }
      const target = resolveTerminalTabStripDropTarget(strip, group, tabs, hit, x)
      if (!target) {
        return null
      }
      if (target.kind === 'insert') {
        preview.leave()
        return {
          id: `gap:${group.id}:${target.index}`,
          rect: target.rect,
          overlayKind: 'insertion',
          drop: () => {
            preview.restore()
            if (single) {
              moveSinglePaneTab(source, group, target.index)
            } else {
              args.detach(group.id, target.index)
            }
          }
        }
      }
      tab = target.tab
      label = target
      if (tab.id === source.id) {
        preview.restore()
        return null
      }
    } else {
      const active = groups.find((g) => g.id === body?.dataset.tabGroupBodyId)?.activeTabId
      tab = tabs.find((t) =>
        surface ? t.entityId === surface.dataset.terminalTabId : t.id === active
      )
      if (!tab || !groups.some((group) => group.activeTabId === tab?.id)) {
        return null
      }
    }
    if (
      tab.contentType !== 'terminal' ||
      tab.entityId === tabId ||
      !ptyId ||
      layout.ptyIdsByLeafId?.[leafId] !== ptyId ||
      source.executionHostId !== tab.executionHostId ||
      (environmentId && !serverLayoutApplyRoute(environmentId, worktreeId)?.movesPanesToTabs)
    ) {
      return null
    }
    const destination = state.terminalLayoutsByTabId[tab.entityId]
    if (
      !destination ||
      (layout.chatLeafId === leafId && (destination.chatLeafId || tab.viewMode === 'chat'))
    ) {
      return null
    }
    const placement = terminalPaneDropPlacement(tab, destination, label ? undefined : { x, y })
    if (!placement) {
      return null
    }
    const target = tab
    if (label) {
      preview.hover(target, label.element)
    } else {
      preview.leave()
    }
    const shown = groups.some((group) => group.activeTabId === target.id)
    return {
      id: `pane:${target.id}:${placement.targetLeafId}:${placement.side}`,
      rect: label && !shown ? label.rect : placement.rect,
      drop: () => {
        committed = true
        moveTerminalPaneToTab({
          source,
          target,
          leafId,
          ptyId,
          targetLeafId: placement.targetLeafId,
          side: placement.side,
          preview
        })
      }
    }
  }
  return {
    followOutside: (event) => {
      const outside = leaves !== null && isOutsideDropWindow(event.clientX, event.clientY)
      if (outside) {
        clearTabSpot()
      }
      tracker.update(
        event,
        outside
          ? {
              deps: [leaves],
              build: () => ({
                items: describe() ?? [],
                label: windowDropLabel(1, 'items', picked?.customLabel ?? picked?.label)
              })
            }
          : null
      )
    },
    dropOutside: (event) => {
      const drop =
        leaves && dropOnOtherWindow(event, worktreeId, describe, takeTab, () => putBack?.())
      if (drop) {
        tracker.clear(drop)
      }
      return Boolean(drop)
    },
    resolve: (x, y) => {
      const target = resolve(x, y)
      preview.badge?.move(x, y)
      if (!target) {
        preview.leave()
      }
      return target
    },
    end: () => {
      endTabSpot()
      tracker.clear()
      preview.badge?.remove()
      preview.leave()
      if (!committed) {
        preview.restore()
      }
      release()
    }
  }
}
