import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import {
  Platform,
  StyleSheet,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { currentSoftKeyboardHeight } from '../../platform/keyboard/keyboard-occlusion'
import { isTextField } from '../../platform/keyboard/keyboard-persisting-taps'
import { spacing } from '../../theme/mobile-theme'
import { useKeyboardRide } from './keyboard-ride'
import { KEYBOARD_RIDE_FIT, KEYBOARD_RIDE_LAID } from './keyboard-ride-laid'
import { roomAround } from './room-around'

const MESSAGE_BOX = '[data-message-box]'
const ROOM_UNDER_BOX = spacing.sm
// On a phone held on its side the box may not fit: its last line and its buttons then do.
const BOX_PADDING = spacing.md
// Keys that have not come by then are real ones, attached to the phone.
const KEYS_LATE_MS = 400

const placesItself = () => true

/** Scrolls the list just enough that the box being typed in, with its buttons, is not under its edge. */
function keepBoxInSight(column: HTMLElement): () => void {
  let awaited: ReturnType<typeof setTimeout> | undefined
  let readAt = column.firstElementChild?.scrollTop ?? 0
  const look = () => {
    const [field, list] = [document.activeElement, column.firstElementChild]
    if (field === null || !list?.contains(field) || !isTextField(field)) {
      return null
    }
    const box = field.closest(MESSAGE_BOX) ?? field
    return { box, list, ...roomAround(box, list) }
  }
  /** Where the box was when last looked at. */
  let seen: ReturnType<typeof look> = null
  const show = () => {
    const now = look()
    if (now === null) {
      return
    }
    const { box, list, above, under } = now
    // What runs on under a glass bar is out of sight.
    const top = Number.parseFloat(getComputedStyle(list).scrollPaddingTop) || 0
    const fits = box.clientHeight + ROOM_UNDER_BOX <= list.clientHeight - top
    const room = fits ? ROOM_UNDER_BOX : -BOX_PADDING
    if (under < room) {
      list.scrollTop += room - under
    } else if (above < top) {
      list.scrollTop -= Math.min(top - above, under - room)
    }
  }
  const stopWaiting = () => {
    clearTimeout(awaited)
    awaited = undefined
  }
  // Keys on their way out leave the list where the reader has it.
  const fit = () => currentSoftKeyboardHeight() > 0 && show()
  const onLaid = () => {
    stopWaiting()
    fit()
  }
  const growth = new ResizeObserver((grown) => {
    const now = look()
    // Something new over the box, such as a warning, moved it while it was in sight.
    const pushed =
      now !== null &&
      seen !== null &&
      Math.abs(now.above - seen.above) >= 1 &&
      Math.min(seen.above, seen.under) > -now.box.clientHeight
    if (awaited === undefined && (pushed || grown.some(({ target }) => isTextField(target)))) {
      show()
    }
    seen = look()
  })
  const onFocus = ({ target }: FocusEvent) => {
    const list = column.firstElementChild
    if (!list || !(target instanceof Element) || !isTextField(target)) {
      return
    }
    stopWaiting()
    if (currentSoftKeyboardHeight() === 0) {
      // The browser jumps to a field that opens out of sight; it is to come up with the keys.
      const scrollTop = readAt
      queueMicrotask(() => {
        list.scrollTop = scrollTop
      })
      awaited = setTimeout(() => {
        if (currentSoftKeyboardHeight() === 0) {
          stopWaiting()
          show()
        }
      }, KEYS_LATE_MS)
    }
    growth.disconnect()
    growth.observe(target)
    if (list.firstElementChild) {
      growth.observe(list.firstElementChild)
    }
  }
  const onScroll = () => {
    readAt = column.firstElementChild?.scrollTop ?? 0
    seen = look()
  }
  column.addEventListener('scroll', onScroll, { capture: true, passive: true })
  column.addEventListener('focusin', onFocus)
  column.addEventListener(KEYBOARD_RIDE_FIT, fit)
  column.addEventListener(KEYBOARD_RIDE_LAID, onLaid)
  return () => {
    stopWaiting()
    growth.disconnect()
    column.removeEventListener('scroll', onScroll, { capture: true })
    column.removeEventListener('focusin', onFocus)
    column.removeEventListener(KEYBOARD_RIDE_FIT, fit)
    column.removeEventListener(KEYBOARD_RIDE_LAID, onLaid)
  }
}

/** Holds a list whose rows have text fields: it rides up with the keyboard as far as the open one needs. */
export function ListOverKeyboard({
  columnRef,
  pad,
  below,
  style,
  children
}: {
  /** For a caller that asks whose keyboard it is. */
  columnRef?: RefObject<HostInstance | null>
  /** How much of the list the keyboard covers. */
  pad: number
  /** What the caller already keeps clear under the list. */
  below?: number
  style?: StyleProp<ViewStyle>
  /** The list alone. */
  children: ReactNode
}): React.JSX.Element {
  const ownRef = useRef<HostInstance>(null)
  const ref = columnRef ?? ownRef
  const ride = useKeyboardRide(ref, { pad, floor: 0, below, isFollowing: placesItself })
  useEffect(() => {
    const column: unknown = ref.current
    return Platform.OS === 'web' && column instanceof HTMLElement
      ? keepBoxInSight(column)
      : undefined
  }, [ref])
  return (
    <View style={[styles.clip, style]}>
      <View ref={ref} style={[styles.column, ride]}>
        {children}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  clip: { flex: 1, minHeight: 0, overflow: 'hidden' },
  column: { flex: 1, minHeight: 0 }
})
