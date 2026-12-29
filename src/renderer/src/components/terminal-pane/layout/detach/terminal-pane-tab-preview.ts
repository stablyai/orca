import { captureTabDragActivationSnapshot } from '@/components/tab-group/drag/tab-drag-preview-activation'
import { DRAG_HOLD_PREVIEW_MS } from '@/components/tab-group/drag/workspace-hold-preview'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { guardPanePreviewFocus } from './pending-pane-drop-focus'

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
  let selected: {
    tab: Tab
    initial: ReturnType<typeof captureTabDragActivationSnapshot>
    unsubscribe: () => void
    focus: ReturnType<typeof guardPanePreviewFocus>
    forgetFocus?: () => void
  } | null = null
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
  const confirm = () => {
    const owned = selected !== null
    selected?.focus.finish()
    selected?.unsubscribe()
    selected = null
    return owned
  }
  const abandon = () => {
    selected?.forgetFocus?.()
    confirm()
  }
  const stillSelected = (tab: Tab) => {
    const state = useAppStore.getState()
    return (
      state.activeWorktreeId === worktreeId &&
      state.activeGroupIdByWorktree[worktreeId] === tab.groupId &&
      state.groupsByWorktree[worktreeId]?.find((g) => g.id === tab.groupId)?.activeTabId === tab.id
    )
  }
  const restore = () => {
    if (!selected) {
      return
    }
    const { tab, initial } = selected
    confirm()
    if (!stillSelected(tab)) {
      return
    }
    const { groupId } = tab
    const groups = useAppStore.getState().groupsByWorktree[worktreeId] ?? []
    const snapshot = captureTabDragActivationSnapshot(worktreeId)
    const previous = initial.activeTabIdByGroup[groupId]
    if (previous && groups.find((g) => g.id === groupId)?.tabOrder.includes(previous)) {
      snapshot.activeTabIdByGroup[groupId] = previous
    }
    if (groups.some((g) => g.id === initial.activeGroupId)) {
      snapshot.activeGroupId = initial.activeGroupId
    }
    appStoreActions.restoreDragActivationSnapshot(worktreeId, snapshot)
  }
  const select = (tab: Tab) => {
    if (selected?.tab.id === tab.id) {
      return
    }
    if (selected && selected.tab.groupId !== tab.groupId) {
      restore()
    }
    const initial = selected?.initial ?? captureTabDragActivationSnapshot(worktreeId)
    confirm()
    appStoreActions.previewDragActiveTab({
      worktreeId,
      groupId: tab.groupId,
      tabId: tab.id,
      activeGroupId: tab.groupId
    })
    // A manual switch owns the selection even if it later returns to the previewed tab.
    const unsubscribe = subscribeAppStoreKeys(
      ['activeWorktreeId', 'activeGroupIdByWorktree', 'groupsByWorktree'],
      () => {
        if (!stillSelected(tab)) {
          abandon()
        }
      }
    )
    selected = {
      tab,
      initial,
      unsubscribe,
      focus: guardPanePreviewFocus(tab.entityId, leafId, abandon)
    }
  }
  const commit = (tab: Tab, forgetFocus: () => void) => {
    select(tab)
    if (selected) {
      selected.forgetFocus = forgetFocus
      selected.focus.drop()
    }
  }
  const hover = (tab: Tab, element: HTMLElement) => {
    if (label === element) {
      return
    }
    leave()
    label = element
    element.dataset.paneDropTab = ''
    if (selected?.tab.id === tab.id) {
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
    }, DRAG_HOLD_PREVIEW_MS)
  }
  return { hover, commit, leave, restore, confirm, badge }
}
