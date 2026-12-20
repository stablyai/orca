import type { TextProps } from 'react-native'

// Just under the WebView's own long-press, so the menu wins over text selection.
const HOLD_MS = 400
const MOVE_SLOP_PX = 10
// A click the browser synthesizes after a held touch still lands on the span.
const CLICK_AFTER_HOLD_MS = 700

type Held = {
  timer: ReturnType<typeof setTimeout>
  x: number
  y: number
  target: HTMLElement | null
  userSelect: string
}

type SpanEvent = { currentTarget: unknown; preventDefault: () => void }

type SpanTouchEvent = SpanEvent & {
  touches: ArrayLike<{ clientX: number; clientY: number }>
  cancelable?: boolean
}

// One finger holds one span at a time, so the press in flight lives outside any render.
let held: Held | null = null
let firedAt = 0
// Only the held span swallows its click; a tap on another link right after still opens.
let firedOn: unknown = null

function release(): void {
  if (!held) {
    return
  }
  clearTimeout(held.timer)
  if (held.target) {
    held.target.style.userSelect = held.userSelect
    held.target.style.webkitUserSelect = held.userSelect
  }
  held = null
}

function recentlyFiredOn(span: unknown): boolean {
  return span === firedOn && Date.now() - firedAt < CLICK_AFTER_HOLD_MS
}

/** react-native-web's Text has no onLongPress, so a held touch is timed on the span's own DOM events. */
export function textLongPressProps(
  onPress: () => void,
  onLongPress: (() => void) | undefined
): Pick<TextProps, 'onPress'> {
  if (!onLongPress) {
    return { onPress }
  }
  const fire = () => {
    firedAt = Date.now()
    firedOn = held?.target ?? null
    // The WebView would otherwise start selecting the held word under the menu.
    if (held?.target) {
      held.target.style.userSelect = 'none'
      held.target.style.webkitUserSelect = 'none'
    }
    window.getSelection()?.removeAllRanges()
    onLongPress()
  }
  const handlers = {
    onPress: (event?: { currentTarget?: unknown }) => {
      if (!recentlyFiredOn(event?.currentTarget)) {
        onPress()
      }
    },
    onTouchStart: (event: SpanTouchEvent) => {
      release()
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      if (!touch) {
        return
      }
      const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
      held = {
        timer: setTimeout(fire, HOLD_MS),
        x: touch.clientX,
        y: touch.clientY,
        target,
        userSelect: target?.style.userSelect ?? ''
      }
    },
    onTouchMove: (event: SpanTouchEvent) => {
      const touch = event.touches[0]
      if (
        held &&
        (!touch ||
          Math.abs(touch.clientX - held.x) > MOVE_SLOP_PX ||
          Math.abs(touch.clientY - held.y) > MOVE_SLOP_PX)
      ) {
        release()
      }
    },
    onTouchEnd: (event: SpanTouchEvent) => {
      release()
      if (recentlyFiredOn(event.currentTarget) && event.cancelable !== false) {
        event.preventDefault()
      }
    },
    onTouchCancel: release,
    // Android's WebView reports a held touch here too, and a mouse its secondary button.
    onContextMenu: (event: SpanEvent) => {
      event.preventDefault()
      if (!recentlyFiredOn(event.currentTarget)) {
        release()
        firedAt = Date.now()
        firedOn = event.currentTarget
        onLongPress()
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web's Text forwards these DOM handlers, which React Native's TextProps does not name.
  return handlers as Pick<TextProps, 'onPress'>
}
