import { createElement, useLayoutEffect, useRef, type ReactElement, type RefObject } from 'react'
import { Platform, type HostInstance, type ViewStyle } from 'react-native'
import {
  hasChatDismissZonePublisher,
  isInteractiveKeyboardDragActive,
  LIVE_KEYBOARD_INSET_CSS_VAR,
  LIVE_KEYBOARD_TRANSITION_CSS_VAR,
  measureChatDismissZone,
  reportChatDismissZone,
  subscribeInteractiveKeyboardDragSettled,
  syncSettledKeyboardInset
} from '../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { useKeyboardOcclusion } from '../../../platform/keyboard/keyboard-occlusion'

export function liveKeyboardBottomPadStyle(
  settledBottomPad: number,
  floorBottomInset: number,
  paddingTop?: number
): ViewStyle {
  const settled = Math.max(0, settledBottomPad)
  const top = paddingTop === undefined ? {} : { paddingTop }
  if (Platform.OS !== 'web' || !hasChatDismissZonePublisher()) {
    return { ...top, paddingBottom: settled }
  }
  const floor = Math.max(0, floorBottomInset)
  const varExpr = `var(${LIVE_KEYBOARD_INSET_CSS_VAR}, ${settled}px)`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web forwards CSS var() and transition strings directly to inline styles.
  return {
    ...top,
    paddingBottom: floor > 0 ? `max(${varExpr}, ${floor}px)` : varExpr,
    transitionProperty: 'padding-bottom',
    transitionDuration: `var(${LIVE_KEYBOARD_TRANSITION_CSS_VAR}, 0ms)`,
    transitionTimingFunction: 'cubic-bezier(0.38, 0.7, 0.125, 1)'
  } as unknown as ViewStyle
}

type ReporterProps = {
  readonly anchorRef: RefObject<HostInstance | null>
  /** The suggestion menu lies over the transcript and scrolls on its own drags. */
  readonly menuOpen: boolean
}
const SCROLL_REST_MS = 100
const QUEUED_EDITOR = '[data-testid="queued-card-editor"]'

function ActiveChatDismissZoneReporter({ anchorRef, menuOpen }: ReporterProps): null {
  const keyboardHeight = useKeyboardOcclusion()
  const active = keyboardHeight > 0 && !menuOpen
  const ownerRef = useRef<symbol | null>(null)
  const scheduleRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    ownerRef.current ??= Symbol('chat-dismiss-zone')
    const owner = ownerRef.current
    const anchor: unknown = active ? anchorRef.current : null
    const anchorEl =
      typeof HTMLElement !== 'undefined' &&
      anchor instanceof HTMLElement &&
      !anchor.closest(QUEUED_EDITOR)
        ? anchor
        : null
    const bar = anchorEl?.querySelector<HTMLElement>('[data-testid="native-chat-composer"]') ?? null
    if (!anchorEl || !bar) {
      reportChatDismissZone(owner, null)
      return
    }
    const inset = anchorEl.querySelector<HTMLElement>('[data-testid="native-chat-composer-inset"]')
    const lowerScroll = bar.closest<HTMLElement>('[data-testid="native-chat-lower-scroll"]')
    const chatRoot = bar.closest<HTMLElement>('[data-testid="native-chat-view"]')
    let frame: number | null = null
    let disposed = false
    const publish = (): void => {
      if (disposed || isInteractiveKeyboardDragActive()) {
        return
      }
      const focused = document.activeElement
      if (
        !bar.isConnected ||
        !(focused instanceof Node) ||
        !bar.contains(focused) ||
        (focused instanceof Element && focused.closest(QUEUED_EDITOR))
      ) {
        return reportChatDismissZone(owner, null)
      }
      reportChatDismissZone(
        owner,
        measureChatDismissZone({
          bar: bar.getBoundingClientRect(),
          inset: inset?.getBoundingClientRect() ?? null,
          lower: lowerScroll?.getBoundingClientRect() ?? null,
          chat: chatRoot?.getBoundingClientRect() ?? null,
          viewport: { width: window.innerWidth, height: window.innerHeight }
        })
      )
    }
    const schedule = (): void => {
      if (disposed || frame !== null || isInteractiveKeyboardDragActive()) {
        return
      }
      frame =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => ((frame = null), publish()))
          : (publish(), null)
    }
    scheduleRef.current = schedule
    publish()
    const offSettled = subscribeInteractiveKeyboardDragSettled(publish)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    ;[bar, inset, lowerScroll, chatRoot].forEach((el) => el && observer?.observe(el))
    // One report once scrolling rests, not one per frame: each reaches the shell and renders it.
    let resting: ReturnType<typeof setTimeout> | undefined
    const onScroll = (): void => {
      clearTimeout(resting)
      resting = setTimeout(schedule, SCROLL_REST_MS)
    }
    lowerScroll?.addEventListener('scroll', onScroll, { passive: true })
    bar.addEventListener('transitionend', schedule)
    window.addEventListener('resize', schedule)
    document.addEventListener('focusin', schedule, true)
    document.addEventListener('focusout', schedule, true)
    return () => {
      disposed = true
      scheduleRef.current = null
      if (frame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame)
      }
      offSettled()
      observer?.disconnect()
      clearTimeout(resting)
      lowerScroll?.removeEventListener('scroll', onScroll)
      bar.removeEventListener('transitionend', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', schedule, true)
      document.removeEventListener('focusout', schedule, true)
      reportChatDismissZone(owner, null)
    }
  }, [active, anchorRef])

  useLayoutEffect(() => {
    syncSettledKeyboardInset(keyboardHeight)
    if (active) {
      scheduleRef.current?.()
    }
  }, [active, keyboardHeight])

  return null
}

/** Zero-cost gate on Android and ungranted web: mounts observers and keyboard hooks only when granted. */
export function ChatDismissZoneReporter(props: ReporterProps): ReactElement | null {
  return Platform.OS === 'web' && hasChatDismissZonePublisher()
    ? createElement(ActiveChatDismissZoneReporter, props)
    : null
}
