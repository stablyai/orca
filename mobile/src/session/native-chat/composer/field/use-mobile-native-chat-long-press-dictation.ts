import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { Platform, type HostInstance } from 'react-native'
import { Gesture } from 'react-native-gesture-handler'
import { useComposerLongPressDictation } from '../../../../dictation/composer-long-press-dictation-preference'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import { useMobileDictationCancelDrop } from '../../../../dictation/use-mobile-dictation-cancel-drop'
import type { MobileNativeChatMicProps } from '../dictation/MobileNativeChatComposerMic'
import { focusMobileNativeChatTextDestination } from '../drafts/mobile-native-chat-draft-inputs'
import { SUGGESTION_SWIPE_FAIL_Y } from './mobile-native-chat-prompt-suggestion-swipe'

const LONG_PRESS_MS = 400
const EDITOR = '[data-native-chat-prompt-editor="true"]'

type ReleasePoint = { pageX: number; pageY: number }
type ActivePress = { hold: boolean; settled: boolean; end?: () => void }

export type MobileNativeChatLongPressDictationInput = Pick<
  MobileNativeChatMicProps,
  'dictationMode' | 'onMicPress' | 'onMicPressIn' | 'onMicPressOut'
> & {
  /** The draft itself, not the field's display text: a lone space counts as text. */
  value: string
  focused: boolean
  editable: boolean
  disabled: boolean
  offline: boolean
  micLive: boolean
  dictationFailed: boolean
  draftScopeKey?: string | null
  sendSurfaceId: string
  // The composer's ✕ that a held press may be released over.
  cancelRef: RefObject<HostInstance | null>
}

function canStartLongPress(input: MobileNativeChatLongPressDictationInput): boolean {
  return (
    // A focused field keeps the system's own long press: loupe, caret and paste.
    !input.focused &&
    input.value === '' &&
    input.editable &&
    !input.disabled &&
    !input.offline &&
    !input.micLive &&
    !input.dictationFailed &&
    !!input.onMicPress &&
    (input.dictationMode !== 'hold' || (!!input.onMicPressIn && !!input.onMicPressOut))
  )
}

/** Long-pressing the empty field works the composer's mic. `excludedRight` keeps the suggestion's accept button out. */
export function useMobileNativeChatLongPressDictation(
  input: MobileNativeChatLongPressDictationInput,
  excludedRight: number
) {
  const { cancelRef, draftScopeKey, onMicPressOut, sendSurfaceId } = input
  const canStart = useComposerLongPressDictation() && canStartLongPress(input)
  const live = useContext(MobileDictationLiveContext)
  const release = useMobileDictationCancelDrop(cancelRef, live?.cancel, onMicPressOut)
  const surfaceRef = useRef<HostInstance>(null)
  const latest = useRef({ ...input, canStart, release })
  const eligible = useRef(false)
  const active = useRef<ActivePress | null>(null)
  // Outlives the press: its touchend, which would focus the field, comes after pointerup.
  const claimed = useRef(false)
  const releasePoint = useRef<ReleasePoint | undefined>(undefined)
  const [started, setStarted] = useState(false)
  const enabled = canStart || started

  useLayoutEffect(() => {
    latest.current = { ...input, canStart, release }
    if (!canStart) {
      eligible.current = false
    }
  })

  const end = useCallback((press: ActivePress | null, point?: ReleasePoint) => {
    if (!press || active.current !== press) {
      return
    }
    active.current = null
    setStarted(false)
    if (!press.hold) {
      return
    }
    if (point) {
      latest.current.release({ nativeEvent: point })
    } else {
      latest.current.onMicPressOut?.()
    }
  }, [])

  useEffect(() => {
    const press = active.current
    if (!started || !press) {
      return
    }
    // The mic's live release lands in a sync re-render after this commit; an earlier one ignores the release.
    queueMicrotask(() => {
      press.settled = true
      press.end?.()
    })
  }, [started])

  useLayoutEffect(() => {
    const cleanUpPress = () => {
      eligible.current = false
      end(active.current)
    }
    const surface: unknown = surfaceRef.current
    if (Platform.OS !== 'web' || !(surface instanceof HTMLElement)) {
      return cleanUpPress
    }
    let composing = false
    const onPointerDown = (event: PointerEvent) => {
      if (event.isPrimary) {
        claimed.current = false
        releasePoint.current = undefined
      }
      eligible.current =
        latest.current.canStart &&
        !composing &&
        event.isPrimary &&
        event.pointerType === 'touch' &&
        event.target instanceof Element &&
        event.target.closest(EDITOR) !== null
    }
    // RNGH reports the last tracked move, and it does not track the move that first leaves the view.
    const onPointerUp = (event: PointerEvent) => {
      if (event.isPrimary && event.pointerType === 'touch') {
        releasePoint.current = { pageX: event.pageX, pageY: event.pageY }
      }
    }
    const onContextMenu = (event: Event) => {
      if (eligible.current || claimed.current) {
        event.preventDefault()
      }
    }
    // Also cancels the mousedown, focus and click the browser would derive from this touch.
    const onTouchEnd = (event: TouchEvent) => {
      if (claimed.current && event.cancelable) {
        event.preventDefault()
      }
      if (event.touches.length === 0) {
        claimed.current = false
      }
    }
    const onCompositionStart = () => {
      composing = true
      eligible.current = false
    }
    const onCompositionEnd = () => {
      composing = false
    }
    surface.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    surface.addEventListener('contextmenu', onContextMenu, true)
    surface.addEventListener('touchend', onTouchEnd, { capture: true, passive: false })
    surface.addEventListener('compositionstart', onCompositionStart, true)
    surface.addEventListener('compositionend', onCompositionEnd, true)
    return () => {
      surface.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      surface.removeEventListener('contextmenu', onContextMenu, true)
      surface.removeEventListener('touchend', onTouchEnd, true)
      surface.removeEventListener('compositionstart', onCompositionStart, true)
      surface.removeEventListener('compositionend', onCompositionEnd, true)
      cleanUpPress()
    }
  }, [draftScopeKey, sendSurfaceId, end])

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .enabled(enabled)
        .activateAfterLongPress(LONG_PRESS_MS)
        .maxPointers(1)
        .shouldCancelWhenOutside(false)
        .hitSlop({ right: -excludedRight })
        // Fail offsets also stop RNGH's web Pan activating by distance before the long press.
        .failOffsetX([-SUGGESTION_SWIPE_FAIL_Y, SUGGESTION_SWIPE_FAIL_Y])
        .failOffsetY([-SUGGESTION_SWIPE_FAIL_Y, SUGGESTION_SWIPE_FAIL_Y])
        .onBegin(() => {
          if (Platform.OS !== 'web') {
            eligible.current = latest.current.canStart
          }
        })
        .onStart(() => {
          const mic = latest.current
          if (!eligible.current || !mic.canStart || active.current) {
            return
          }
          eligible.current = false
          claimed.current = true
          const hold = mic.dictationMode === 'hold'
          active.current = { hold, settled: false }
          setStarted(true)
          if (mic.draftScopeKey) {
            focusMobileNativeChatTextDestination(mic.draftScopeKey)
          }
          if (hold) {
            mic.onMicPressIn?.()
          } else {
            mic.onMicPress?.()
          }
        })
        .onFinalize((event, success) => {
          eligible.current = false
          const press = active.current
          if (!press) {
            return
          }
          const point = success
            ? (releasePoint.current ?? { pageX: event.absoluteX, pageY: event.absoluteY })
            : undefined
          if (press.settled) {
            end(press, point)
          } else {
            press.end ??= () => end(press, point)
          }
        }),
    [enabled, excludedRight, end]
  )

  return { gesture, surfaceRef, enabled }
}
