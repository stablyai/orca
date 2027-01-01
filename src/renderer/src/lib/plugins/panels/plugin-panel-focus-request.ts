import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { isVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'

/** A page that takes longer than this gets no keyboard: the user no longer expects it to move. */
const FOCUS_REQUEST_MS = 10_000

/** What the user types in one of these never reaches this window. */
const GUEST_SELECTOR = 'webview, iframe'
const DIALOG_SELECTOR = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'
const PLACE_KEYS = ['rightSidebarOpen', 'activeWorktreeId', 'rightSidebarRouteRequestId'] as const

/** The user picked a panel's tab or opened the sidebar; `tabKey` is null until the sidebar shows one. */
export type PluginPanelFocusRequest = {
  tabKey: string | null
  readonly end: () => void
  /** False once anything but this act changed the sidebar's route or the workspace. */
  readonly placeUnchanged: () => boolean
  readonly focusedBefore: Element | null
}

let current: PluginPanelFocusRequest | null = null
const listeners = new Set<() => void>()

function setCurrent(next: PluginPanelFocusRequest | null): void {
  current = next
  for (const listener of listeners) {
    listener()
  }
}

export function currentPluginPanelFocusRequest(): PluginPanelFocusRequest | null {
  return current
}

export function subscribePluginPanelFocusRequest(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Call only from the user's own act, as it happens, never for a plugin's or an agent's: it is what
 * lets a panel with `whenShown: "focus"` take the keyboard. Their next input ends it.
 */
export function requestPluginPanelFocus(pickedTabKey: string | null): void {
  current?.end()
  const possible = usePluginPanelsStore
    .getState()
    .plugins.some((plugin) =>
      plugin.panels.some(
        (panel) => panel.focusWhenShown === true && (pickedTabKey ?? panel.tabKey) === panel.tabKey
      )
    )
  if (!possible) {
    return
  }
  const controller = new AbortController()
  const { activeWorktreeId, rightSidebarRouteRequestId } = useAppStore.getState()
  const focusedBefore = document.activeElement
  const request: PluginPanelFocusRequest = {
    tabKey: pickedTabKey,
    end: () => controller.abort(),
    placeUnchanged: () => {
      const now = useAppStore.getState()
      return (
        now.rightSidebarOpen &&
        now.activeWorktreeId === activeWorktreeId &&
        now.rightSidebarRouteRequestId === rightSidebarRouteRequestId
      )
    },
    focusedBefore
  }
  for (const input of ['pointerdown', 'keydown', 'compositionstart', 'beforeinput']) {
    window.addEventListener(input, request.end, { capture: true, signal: controller.signal })
  }
  window.addEventListener('blur', request.end, { signal: controller.signal })
  const unsubscribePlace = subscribeAppStoreKeys(PLACE_KEYS, () => {
    if (!request.placeUnchanged()) {
      request.end()
    }
  })
  // From a guest page only a panel that is ready at once: typing there while it loads goes unseen.
  const timer = setTimeout(
    request.end,
    focusedBefore?.matches(GUEST_SELECTOR) ? 0 : FOCUS_REQUEST_MS
  )
  controller.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    unsubscribePlace()
    if (current === request) {
      setCurrent(null)
    }
  })
  setCurrent(request)
}

/** The sidebar now shows this opted-in panel, or none: the only panel a request can be for. */
export function settlePluginPanelFocus(shownTabKey: string | null): void {
  if (!current) {
    return
  }
  current.tabKey ??= shownTabKey
  if (shownTabKey === null || current.tabKey !== shownTabKey) {
    current.end()
  }
}

export function endPluginPanelFocus(tabKey: string): void {
  if (current?.tabKey === tabKey) {
    current.end()
  }
}

/** The one check before a panel's page gets the keyboard, made as it moves. When in doubt, no. */
export function mayFocusPluginPanel(request: PluginPanelFocusRequest, frame: Element): boolean {
  const { activeElement } = document
  const surface = frame.closest('[data-plugin-panel-surface]')
  return (
    current === request &&
    request.tabKey !== null &&
    surface?.getAttribute('data-plugin-panel-surface') === request.tabKey &&
    request.placeUnchanged() &&
    (activeElement === request.focusedBefore || !activeElement?.matches(GUEST_SELECTOR)) &&
    ![...document.querySelectorAll(DIALOG_SELECTOR)].some((dialog) =>
      isVisibleOverlay(dialog, { includeAriaHidden: true, ignoreDismissed: true })
    )
  )
}

/** The user's own toggle; a plugin's `commands.run` uses the store action, which moves no focus. */
export function toggleRightSidebarByUser(): void {
  useAppStore.getState().toggleRightSidebar()
  if (useAppStore.getState().rightSidebarOpen) {
    requestPluginPanelFocus(null)
  } else {
    current?.end()
  }
}
