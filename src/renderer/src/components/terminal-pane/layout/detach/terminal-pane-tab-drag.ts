import type {
  PaneExternalDrag,
  PaneExternalDropTarget
} from '@/lib/pane-manager/pane-manager-types'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { moveTabToGroup } from '@/components/tab-bar/pane-actions/tab-move-to-pane-column'
import { useAppStore } from '@/store/index'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { holdTerminalPaneMount } from '../split/terminal-pane-split-request-routing'
import { moveTerminalPaneToTab } from './move-terminal-pane-to-tab'
import { terminalPaneDropPlacement } from './terminal-pane-drop-placement'
import { createPaneTabPreview } from './terminal-pane-tab-preview'
import { resolveTerminalTabStripDropTarget } from './terminal-tab-strip-drop-target'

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
}): PaneExternalDrag {
  const { worktreeId, tabId, leafId, ptyId } = args
  const release = holdTerminalPaneMount(tabId, worktreeId)
  const preview = createPaneTabPreview(worktreeId, leafId, args.refresh)
  const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)
  let committed = false

  function resolve(x: number, y: number): PaneExternalDropTarget | null {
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
        preview.select(target)
        committed = true
        moveTerminalPaneToTab({
          source,
          target,
          leafId,
          ptyId,
          targetLeafId: placement.targetLeafId,
          side: placement.side,
          accepted: preview.confirm,
          refused: preview.restore
        })
      }
    }
  }
  return {
    resolve: (x, y) => {
      const target = resolve(x, y)
      preview.badge?.move(x, y)
      if (!target) {
        preview.leave()
      }
      return target
    },
    end: () => {
      preview.badge?.remove()
      preview.leave()
      if (!committed) {
        preview.restore()
      }
      release()
    }
  }
}
