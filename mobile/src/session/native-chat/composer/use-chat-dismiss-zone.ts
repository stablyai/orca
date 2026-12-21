import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Platform, type HostInstance, type ViewStyle } from 'react-native'
import {
  isInteractiveKeyboardDragActive,
  LIVE_KEYBOARD_INSET_CSS_VAR,
  LIVE_KEYBOARD_TRANSITION_CSS_VAR,
  measureChatDismissZone,
  reportChatDismissZone,
  subscribeInteractiveKeyboardDragSettled
} from '../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { useKeyboardOcclusion } from '../../../platform/keyboard/keyboard-occlusion'

/** Binds chat root bottom padding to the native live inset CSS var on web so drags never trigger React re-renders. */
export function liveKeyboardBottomPadStyle(
  settledBottomPad: number,
  floorBottomInset: number,
  paddingTop?: number
): ViewStyle {
  const settled = Math.max(0, settledBottomPad)
  const top = paddingTop === undefined ? {} : { paddingTop }
  if (Platform.OS !== 'web') {
    return { ...top, paddingBottom: settled }
  }
  const floor = Math.max(0, floorBottomInset)
  const paddingBottom =
    floor > 0
      ? `max(var(${LIVE_KEYBOARD_INSET_CSS_VAR}, ${settled}px), ${floor}px)`
      : `var(${LIVE_KEYBOARD_INSET_CSS_VAR}, ${settled}px)`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web forwards CSS var() and transition strings directly to inline styles.
  return {
    ...top,
    paddingBottom,
    transitionProperty: 'padding-bottom',
    transitionDuration: `var(${LIVE_KEYBOARD_TRANSITION_CSS_VAR}, 0ms)`,
    transitionTimingFunction: 'cubic-bezier(0.38, 0.7, 0.125, 1)'
  } as unknown as ViewStyle
}

/** Null-returning leaf component mounted inside the web composer allocation so keyboard changes never re-render the composer. */
export function ChatDismissZoneReporter({
  anchorRef
}: {
  readonly anchorRef: RefObject<HostInstance | null>
}): null {
  const keyboardHeight = useKeyboardOcclusion()
  const active = Platform.OS === 'web' && keyboardHeight > 0
  const ownerRef = useRef<symbol | null>(null)
  const scheduleRef = useRef<(() => void) | null>(null)
  ownerRef.current ??= Symbol('chat-dismiss-zone')

  useLayoutEffect(() => {
    const owner = ownerRef.current!
    const anchor: unknown = active ? anchorRef.current : null
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      !(anchor instanceof HTMLElement) ||
      anchor.closest('[data-testid="queued-card-editor"]')
    ) {
      reportChatDismissZone(owner, null)
      return
    }
    const bar = anchor.querySelector<HTMLElement>('[data-testid="native-chat-composer"]')
    if (!bar) {
      reportChatDismissZone(owner, null)
      return
    }
    const inset = anchor.querySelector<HTMLElement>('[data-testid="native-chat-composer-inset"]')
    const lowerScroll = anchor.closest<HTMLElement>('[data-testid="native-chat-lower-scroll"]')
    const chatRoot = anchor.closest<HTMLElement>('[data-testid="native-chat-view"]')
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
        (focused instanceof Element && focused.closest('[data-testid="queued-card-editor"]'))
      ) {
        reportChatDismissZone(owner, null)
        return
      }
      reportChatDismissZone(
        owner,
        measureChatDismissZone({
          barRect: bar.getBoundingClientRect(),
          insetRect: inset?.getBoundingClientRect() ?? null,
          clipRect: lowerScroll?.getBoundingClientRect() ?? null,
          viewportHeight: window.innerHeight
        })
      )
    }
    const schedule = (): void => {
      if (disposed || frame !== null) {
        return
      }
      frame =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => {
              frame = null
              publish()
            })
          : (publish(), null)
    }

    scheduleRef.current = schedule
    publish()
    const unsubscribeDragSettled = subscribeInteractiveKeyboardDragSettled(publish)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    for (const el of [bar, inset, lowerScroll, chatRoot]) {
      if (el) {
        observer?.observe(el)
      }
    }
    lowerScroll?.addEventListener('scroll', schedule, { passive: true })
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
      unsubscribeDragSettled()
      observer?.disconnect()
      lowerScroll?.removeEventListener('scroll', schedule)
      bar.removeEventListener('transitionend', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', schedule, true)
      document.removeEventListener('focusout', schedule, true)
      reportChatDismissZone(owner, null)
    }
  }, [active, anchorRef])

  useLayoutEffect(() => {
    if (active) {
      scheduleRef.current?.()
    }
  }, [active, keyboardHeight])

  return null
}
