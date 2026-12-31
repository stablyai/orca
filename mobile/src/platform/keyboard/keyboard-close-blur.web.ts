import { Keyboard } from 'react-native'
import { hostOs } from '../host-os.web'
import { setKeyboardLeaving } from './keyboard-leaving.web'
import { subscribeSoftKeyboard } from './keyboard-occlusion.web'
import { isTextField } from './keyboard-persisting-taps'

// Chromium hides the IME itself to show a tapped autocorrected word's menu; Back comes with no touch.
const FIELD_TAP_HIDE_WINDOW_MS = 1000
const KEYBOARD_REOPEN_DELAY_MS = 50
// A keyboard's mic switches to a voice IME, which closes the keyboard and opens again ~250 ms later; Back opens none.
const IME_SWITCH_WINDOW_MS = 1000
// A hardware keystroke closes the IME (Gboard hides itself); the close reaches the page a few hundred ms later.
const HARDWARE_KEY_CLOSE_WINDOW_MS = 1000
// Matches terminal TAP_SLOP so finger wobble inside a 44 pt button never swaps focus-driven UI before release.
const DRAG_SLOP_PX = 24
const INTERACTIVE_TARGET_SELECTOR =
  'button, a[href], input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [tabindex]:not([tabindex="-1"])'

type PendingBlur = {
  readonly field: HTMLElement
  readonly closedAt: number
  readonly timer: ReturnType<typeof setTimeout>
}

type ActivePointer = {
  readonly pointerId: number
  readonly target: Node
  readonly x: number
  readonly y: number
}

// Android raises the IME only for a new focus session, as for the terminal live input.
function reopenKeyboard(field: HTMLElement): void {
  if (document.activeElement === field) {
    field.blur()
    field.focus()
  }
}

// An empty field has no autocorrected word to tap, so a hide there is Back, even right after the focusing tap.
function isEmptyTextField(field: HTMLElement): boolean {
  return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
    ? field.value === ''
    : field.isContentEditable &&
        field.textContent === '' &&
        field.querySelectorAll('p, div').length <= 1 &&
        field.querySelectorAll('br').length <= 1
}

function isInteractiveTarget(target: Node): boolean {
  const element = target instanceof Element ? target : target.parentElement
  return element !== null && element.closest(INTERACTIVE_TARGET_SELECTOR) !== null
}

function blurField(field: HTMLElement): void {
  Keyboard.dismiss()
  // RN Web's Keyboard.dismiss only tracks TextInput; blur raw inputs and contenteditable editors directly too.
  if (document.activeElement === field) {
    field.blur()
  }
}

// Android Back hides the IME without blurring; blur once it stays closed or the user touches/drags outside so scrolling cannot reopen it.
export function startBlurringOnKeyboardClose(): () => void {
  if (hostOs() !== 'android') {
    return () => {}
  }
  let lastTouch: { target: Node; at: number; pointerId: number } | null = null
  let activePointer: ActivePointer | null = null
  let pendingBlur: PendingBlur | null = null
  let pendingReopen: ReturnType<typeof setTimeout> | undefined
  let outsidePointer: ActivePointer | null = null
  let blurAfterOutsidePress = false
  let lastKeyAt = Number.NEGATIVE_INFINITY
  let lastPhysicalKeyAt = Number.NEGATIVE_INFINITY

  const onPointerMove = (event: PointerEvent): void => {
    if (
      pendingBlur === null ||
      outsidePointer === null ||
      event.pointerId !== outsidePointer.pointerId
    ) {
      return
    }
    if (
      Math.hypot(event.clientX - outsidePointer.x, event.clientY - outsidePointer.y) > DRAG_SLOP_PX
    ) {
      flushPendingBlur()
    }
  }

  const clearOutsidePointer = (): void => {
    if (outsidePointer === null) {
      return
    }
    outsidePointer = null
    document.removeEventListener('pointermove', onPointerMove, { capture: true })
  }

  const trackOutsidePointer = (pointer: ActivePointer): void => {
    if (outsidePointer === null) {
      document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true })
    }
    outsidePointer = pointer
  }

  const cancelPendingBlur = (): void => {
    if (pendingBlur !== null) {
      clearTimeout(pendingBlur.timer)
      pendingBlur = null
      setKeyboardLeaving(false)
    }
    blurAfterOutsidePress = false
    clearOutsidePointer()
  }

  const cancelPendingReopen = (): void => {
    clearTimeout(pendingReopen)
    pendingReopen = undefined
  }

  // Back sends the page no key; a physical key just before the close, or any key after it (the IME relays
  // hardware keys while composing), is a hardware keyboard still typing.
  const isHardwareTypingSince = (closedAt: number): boolean =>
    lastPhysicalKeyAt >= closedAt - HARDWARE_KEY_CLOSE_WINDOW_MS || lastKeyAt > closedAt

  const flushPendingBlur = (): void => {
    const current = pendingBlur
    if (current === null) {
      return
    }
    cancelPendingBlur()
    if (document.activeElement === current.field && !isHardwareTypingSince(current.closedAt)) {
      blurField(current.field)
    }
  }

  const onBlurTimeout = (): void => {
    if (pendingBlur === null) {
      return
    }
    if (outsidePointer !== null) {
      // Wait for an active interactive press to release so focus-driven UI does not collapse mid-tap.
      blurAfterOutsidePress = true
      return
    }
    flushPendingBlur()
  }

  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target instanceof Node ? event.target : null
    lastTouch =
      target !== null ? { target, at: performance.now(), pointerId: event.pointerId } : null
    activePointer =
      target !== null
        ? { pointerId: event.pointerId, target, x: event.clientX, y: event.clientY }
        : null
    if (
      pendingBlur === null ||
      activePointer === null ||
      pendingBlur.field.contains(activePointer.target)
    ) {
      return
    }
    // Keep focus through pointerdown on interactive controls so focus-driven UI (Close, slash menu) does not swap under a tap.
    if (isInteractiveTarget(activePointer.target)) {
      trackOutsidePointer(activePointer)
      return
    }
    flushPendingBlur()
  }

  const onPointerUp = (event: PointerEvent): void => {
    if (activePointer !== null && event.pointerId === activePointer.pointerId) {
      activePointer = null
    }
    if (outsidePointer !== null && event.pointerId === outsidePointer.pointerId) {
      clearOutsidePointer()
      if (blurAfterOutsidePress && pendingBlur !== null) {
        blurAfterOutsidePress = false
        clearTimeout(pendingBlur.timer)
        // Defer one tick so click/onPress lands on the still-focused control before blurring.
        pendingBlur = { ...pendingBlur, timer: setTimeout(onBlurTimeout, 0) }
      }
    }
  }

  const onPointerCancel = (event: PointerEvent): void => {
    if (activePointer !== null && event.pointerId === activePointer.pointerId) {
      activePointer = null
    }
    // An edge-swipe Back gesture cancels its initial touch; never treat that cancelled touch as an autocorrect tap.
    if (lastTouch !== null && event.pointerId === lastTouch.pointerId) {
      lastTouch = null
    }
    if (outsidePointer !== null && event.pointerId === outsidePointer.pointerId) {
      flushPendingBlur()
    }
  }

  const onFocusOut = (event: FocusEvent): void => {
    // End stale blur timers once the field leaves focus (e.g. keyboard button blur-then-refocus before onShow arrives).
    if (pendingBlur !== null && event.target === pendingBlur.field) {
      cancelPendingBlur()
    }
  }

  const onWheel = (event: WheelEvent): void => {
    if (
      pendingBlur !== null &&
      !(event.target instanceof Node && pendingBlur.field.contains(event.target))
    ) {
      flushPendingBlur()
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    lastKeyAt = performance.now()
    setKeyboardLeaving(false)
    // Only a physical key has a code; soft keyboards type through the IME as keyCode 229 with none.
    if (event.code !== '') {
      lastPhysicalKeyAt = lastKeyAt
    }
  }

  document.addEventListener('pointerdown', onPointerDown, { capture: true })
  document.addEventListener('pointerup', onPointerUp, { capture: true, passive: true })
  document.addEventListener('pointercancel', onPointerCancel, { capture: true })
  document.addEventListener('focusout', onFocusOut, { capture: true })
  document.addEventListener('wheel', onWheel, { capture: true, passive: true })
  document.addEventListener('keydown', onKeyDown, { capture: true })

  const unsubscribeKeyboard = subscribeSoftKeyboard(
    () => {
      cancelPendingBlur()
      cancelPendingReopen()
    },
    () => {
      const closedAt = performance.now()
      const field = document.activeElement
      const touch = lastTouch
      lastTouch = null
      cancelPendingBlur()
      cancelPendingReopen()
      if (
        field instanceof HTMLElement &&
        touch !== null &&
        field.contains(touch.target) &&
        !isEmptyTextField(field) &&
        closedAt - touch.at <= FIELD_TAP_HIDE_WINDOW_MS
      ) {
        pendingReopen = setTimeout(() => {
          pendingReopen = undefined
          reopenKeyboard(field)
        }, KEYBOARD_REOPEN_DELAY_MS)
      } else if (field instanceof HTMLElement && isTextField(field)) {
        const downOutside =
          activePointer !== null && !field.contains(activePointer.target) ? activePointer : null
        if (downOutside !== null && !isInteractiveTarget(downOutside.target)) {
          if (!isHardwareTypingSince(closedAt)) {
            blurField(field)
          }
          return
        }
        // Leave alone a field focus moved to meanwhile.
        pendingBlur = {
          field,
          closedAt,
          timer: setTimeout(onBlurTimeout, IME_SWITCH_WINDOW_MS)
        }
        if (downOutside !== null) {
          trackOutsidePointer(downOutside)
        } else if (!isHardwareTypingSince(closedAt)) {
          setKeyboardLeaving(true)
        }
      }
    }
  )

  return () => {
    cancelPendingBlur()
    cancelPendingReopen()
    unsubscribeKeyboard()
    activePointer = null
    document.removeEventListener('pointerdown', onPointerDown, { capture: true })
    document.removeEventListener('pointerup', onPointerUp, { capture: true })
    document.removeEventListener('pointercancel', onPointerCancel, { capture: true })
    document.removeEventListener('focusout', onFocusOut, { capture: true })
    document.removeEventListener('wheel', onWheel, { capture: true })
    document.removeEventListener('keydown', onKeyDown, { capture: true })
  }
}
