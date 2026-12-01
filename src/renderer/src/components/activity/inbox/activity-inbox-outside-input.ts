import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'CapsLock', 'Control', 'Fn', 'Meta', 'Shift'])
const GUEST_SELECTOR = 'iframe, webview'

function isVisibleBrowserPage(browserPageId: string): boolean {
  const state = useAppStore.getState()
  const isActiveInGroup = (worktreeId: string): boolean => {
    const owner = resolveBrowserWorkspaceOwner(state, browserPageId, worktreeId)
    if (!owner) {
      return false
    }
    const browser = state.browserTabsByWorktree[worktreeId]?.find(
      (tab) => tab.id === owner.workspaceId
    )
    if (!browser || (browser.activePageId ?? browser.id) !== browserPageId) {
      return false
    }
    const wrapper = state.unifiedTabsByWorktree[worktreeId]?.find(
      (tab) => tab.contentType === 'browser' && tab.entityId === owner.workspaceId
    )
    return Boolean(
      wrapper &&
      state.groupsByWorktree[worktreeId]?.some(
        (group) => group.id === wrapper.groupId && group.activeTabId === wrapper.id
      )
    )
  }
  return Boolean(
    (state.activeView === 'terminal' &&
      state.activeWorktreeId &&
      isActiveInGroup(state.activeWorktreeId)) ||
    (selectFloatingWorkspacePanelVisible(state) && isActiveInGroup(FLOATING_TERMINAL_WORKTREE_ID))
  )
}

function watchActivityInboxOutsideInput(
  root: HTMLElement,
  actionsTarget: HTMLElement | null | undefined,
  signal: AbortSignal,
  release: () => void
): () => void {
  const doc = root.ownerDocument
  const view = doc.defaultView
  if (!view) {
    return () => {}
  }
  const shell = root.closest('[data-sidebar-content-shell]')
  const insideActivity = (target: EventTarget | null): boolean =>
    target instanceof view.Node &&
    (shell?.isConnected
      ? shell.contains(target) &&
        !(target instanceof view.Element && target.closest('[data-sidebar-workspace-footer]'))
      : root.contains(target) || actionsTarget?.contains(target) === true)
  const onPointerDown = (event: PointerEvent): void => {
    if (!insideActivity(event.target)) {
      release()
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      event.repeat ||
      event.key === 'Process' ||
      MODIFIER_KEYS.has(event.key) ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    if (!insideActivity(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
      release()
    }
  }

  let opening = true
  let lastGuest = doc.activeElement?.closest(GUEST_SELECTOR) ?? null
  let blurCheck: number | undefined
  const checkGuest = (target: Element | null): void => {
    const guest = target?.closest(GUEST_SELECTOR) ?? null
    const previous = lastGuest
    lastGuest = guest
    if (!opening && guest && guest !== previous && !insideActivity(guest)) {
      release()
    }
  }
  const onFocus = (event: FocusEvent): void => {
    if (event.target instanceof view.Element) {
      checkGuest(event.target)
    }
  }
  const onBlur = (event: FocusEvent): void => {
    if (event.target !== view || opening) {
      return
    }
    view.clearTimeout(blurCheck)
    blurCheck = view.setTimeout(() => checkGuest(doc.activeElement), 0)
  }
  view.addEventListener('pointerdown', onPointerDown, { capture: true, signal })
  view.addEventListener('keydown', onKeyDown, { capture: true, signal })
  view.addEventListener('focus', onFocus, { capture: true, signal })
  view.addEventListener('blur', onBlur, { signal })
  const unsubscribe = view.api?.ui?.onBrowserPagePointerDown?.(({ browserPageId }) => {
    if (!signal.aborted && isVisibleBrowserPage(browserPageId)) {
      release()
    }
  })
  const cleanup = (): void => {
    view.clearTimeout(blurCheck)
    unsubscribe?.()
  }
  if (signal.aborted) {
    cleanup()
  } else {
    signal.addEventListener('abort', cleanup, { once: true })
  }
  return () => {
    lastGuest = doc.activeElement?.closest(GUEST_SELECTOR) ?? null
    opening = false
  }
}

/** Arm after the opening gesture and before acknowledgement can reenter the inbox. */
export function runActivityInboxOpen(
  root: HTMLElement | null,
  actionsTarget: HTMLElement | null | undefined,
  signal: AbortSignal,
  release: () => void,
  open: () => void
): void {
  let finishOpening: (() => void) | undefined
  try {
    if (root) {
      finishOpening = watchActivityInboxOutsideInput(root, actionsTarget, signal, release)
    }
    if (!signal.aborted) {
      open()
    }
  } catch (error) {
    release()
    throw error
  } finally {
    finishOpening?.()
  }
}
