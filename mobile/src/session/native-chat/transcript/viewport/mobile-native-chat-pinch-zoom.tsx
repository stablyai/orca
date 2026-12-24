import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Platform } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import type { LegacyComposedGesture } from 'react-native-gesture-handler'
import {
  nativeChatFontScale,
  updateNativeChatTextSettings,
  useNativeChatTextSettingsFollowingShell
} from '../../preferences/native-chat-text-settings'
import {
  createMobileNativeChatPinchAnchor,
  type MobileNativeChatPinchAnchor
} from './mobile-native-chat-pinch-anchor'
import { nativeChatPinchCommitSize, nativeChatPinchLiveSize } from './mobile-native-chat-pinch-size'

// A pinch resizes the chat text live, then saves the whole-point size once on release for every chat.
// No CSS scale: a scaled transcript reads as the page zooming, not the text growing.
export function useMobileNativeChatPinchGesture(): {
  fontScale: number
  pinchGesture: LegacyComposedGesture
  pinchAnchor: MobileNativeChatPinchAnchor
} {
  const { size } = useNativeChatTextSettingsFollowingShell()
  const [pinched, setPinched] = useState<number | null>(null)
  const saved = useRef(size)
  useEffect(() => {
    saved.current = size
  }, [size])
  const live = useRef<number | null>(null)
  const drawn = useRef(false)
  const pinchBase = useRef(size)
  const committedPreview = useRef<number | null>(null)
  const gestureRevision = useRef(0)
  const [preview] = useState(createMobileNativeChatPinchAnchor)
  const frame = useRef<number | null>(null)
  const dropFrame = (): void => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }
  // Web draws at most one size per frame, marking the text under the fingers just before it rewraps.
  const show = (next: number): void => {
    if (Platform.OS !== 'web') {
      drawn.current = true
      setPinched(next)
      return
    }
    if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        if (live.current !== null) {
          preview.mark()
          drawn.current = true
          setPinched(live.current)
        }
      })
    }
  }
  // Run callbacks on JS to access React state safely; simultaneous native scrolling keeps active lists from stealing pinch recognition.
  const pinchGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Native(),
        Gesture.Pinch()
          .runOnJS(true)
          .onStart((e) => {
            gestureRevision.current += 1
            pinchBase.current = live.current ?? committedPreview.current ?? saved.current
            preview.begin(e.focalX, e.focalY)
          })
          .onUpdate((e) => {
            preview.move(e.focalX, e.focalY)
            const next = nativeChatPinchLiveSize(pinchBase.current, e.scale, Platform.OS === 'web')
            if (next !== live.current) {
              live.current = next
              show(next)
            }
          })
          .onFinalize(() => {
            dropFrame()
            const next = nativeChatPinchCommitSize(
              live.current,
              committedPreview.current ?? saved.current
            )
            live.current = null
            const hadPreview = drawn.current
            drawn.current = false
            if (hadPreview || next !== null) {
              preview.mark()
            }
            preview.end()
            if (next === null) {
              committedPreview.current = null
              setPinched(null)
              return
            }
            const completing = gestureRevision.current
            committedPreview.current = next
            setPinched(next)
            void updateNativeChatTextSettings({ size: next }).then(() => {
              if (gestureRevision.current === completing) {
                committedPreview.current = null
                setPinched(null)
              }
            })
          })
      ),
    [preview]
  )
  useEffect(() => dropFrame, [])
  // The transcript takes the mark as it lays out the new size; drop one no size change drew.
  useEffect(() => {
    preview.settle()
  })

  return { fontScale: nativeChatFontScale(pinched ?? size), pinchGesture, pinchAnchor: preview }
}

// Web: gesture handler 3 defaults to touch-action: none (froze touch scrolling); auto would let a pinch zoom the page instead of the text.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid CSS that the handler copies verbatim to style.touchAction; its union lists single keywords only.
const PAN_WITHOUT_PAGE_ZOOM = 'pan-x pan-y' as ComponentProps<typeof GestureDetector>['touchAction']

// Web: gesture handler 3 also cancels contextmenu by default, which drops Android WebView's Copy menu for selected text.
export function MobileNativeChatPinchZoom({
  gesture,
  children
}: {
  gesture: LegacyComposedGesture
  children: ReactNode
}) {
  // No wrapper: the handler must sit on the scroller, as WebKit reads touch-action only up to the nearest scroller.
  return (
    <GestureDetector gesture={gesture} touchAction={PAN_WITHOUT_PAGE_ZOOM} enableContextMenu>
      {children}
    </GestureDetector>
  )
}
