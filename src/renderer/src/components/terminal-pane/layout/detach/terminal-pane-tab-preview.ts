import { captureTabDragActivationSnapshot } from '@/components/tab-group/drag/tab-drag-preview-activation'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

const TAB_PREVIEW_DELAY_MS = 350

/** Keep the pane's identity under the pointer even after its header unmounts. */
function createDragLabel(leafId: string) {
  const lead = document.querySelector<HTMLElement>(
    `[data-pane-title-leaf-id="${CSS.escape(leafId)}"] .pane-title-lead`
  )
  if (!lead?.title) {
    return null
  }
  const badge = document.createElement('div')
  badge.className =
    'pointer-events-none fixed left-0 top-0 z-[10000] flex h-pill max-w-48 items-center gap-1.5 rounded-md border border-floating-border bg-popover px-2 text-xs text-foreground shadow-floating'
  badge.setAttribute('aria-hidden', 'true')
  const icon = lead.lastElementChild
  if (icon) {
    badge.append(icon.cloneNode(true))
  }
  const title = document.createElement('span')
  title.className = 'truncate'
  title.textContent = lead.title
  badge.append(title)
  document.body.append(badge)
  const { width, height } = badge.getBoundingClientRect()
  return {
    move(x: number, y: number) {
      const left = x + width + 16 <= window.innerWidth ? x + 14 : x - width - 14
      const top = y + height + 16 <= window.innerHeight ? y + 14 : y - height - 14
      badge.style.transform = `translate(${left}px, ${top}px)`
    },
    remove: () => badge.remove()
  }
}

export function createPaneTabPreview(worktreeId: string, leafId: string, refresh: () => void) {
  const badge = createDragLabel(leafId)
  const initial = captureTabDragActivationSnapshot(worktreeId)
  let selected: Tab | null = null
  let label: HTMLElement | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let frame: number | null = null

  const leave = () => {
    label?.removeAttribute('data-pane-drop-tab')
    label = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }
  // Only reverse the selection we made. A closed tab or a later manual selection wins.
  const restore = () => {
    if (!selected) {
      return
    }
    const state = useAppStore.getState()
    const { groupId, id } = selected
    selected = null
    const groups = state.groupsByWorktree[worktreeId] ?? []
    const group = groups.find((g) => g.id === groupId)
    if (
      state.activeWorktreeId !== worktreeId ||
      group?.activeTabId !== id ||
      state.activeGroupIdByWorktree[worktreeId] !== groupId
    ) {
      return
    }
    const snapshot = captureTabDragActivationSnapshot(worktreeId)
    const previous = initial.activeTabIdByGroup[groupId]
    if (previous && group.tabOrder.includes(previous)) {
      snapshot.activeTabIdByGroup[groupId] = previous
    }
    if (groups.some((g) => g.id === initial.activeGroupId)) {
      snapshot.activeGroupId = initial.activeGroupId
    }
    appStoreActions.restoreDragActivationSnapshot(worktreeId, snapshot)
  }
  const select = (tab: Tab) => {
    if (selected?.id === tab.id) {
      return
    }
    if (selected && selected.groupId !== tab.groupId) {
      restore()
    }
    selected = tab
    appStoreActions.previewDragActiveTab({
      worktreeId,
      groupId: tab.groupId,
      tabId: tab.id,
      activeGroupId: tab.groupId
    })
  }
  const hover = (tab: Tab, element: HTMLElement) => {
    if (label === element) {
      return
    }
    leave()
    label = element
    element.dataset.paneDropTab = ''
    if (selected?.id === tab.id) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      if (!element.isConnected) {
        return
      }
      refresh()
      if (label !== element || !element.isConnected) {
        return
      }
      select(tab)
      frame = requestAnimationFrame(refresh)
    }, TAB_PREVIEW_DELAY_MS)
  }
  return { hover, select, leave, restore, badge }
}
