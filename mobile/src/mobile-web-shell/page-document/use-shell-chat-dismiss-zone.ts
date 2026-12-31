import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import type { OrcaMobileWebShellViewProps } from '../../../modules/orca-mobile-web-shell/src/index'
import { setInteractiveKeyboardDragActive } from '../../platform/keyboard/keyboard-occlusion'
import {
  sameChatDismissZone,
  type BridgeChatDismissZone
} from '../bridge/page-geometry/bridge-chat-dismiss-zone'

type SessionZone = { readonly sessionId: string; readonly zone: BridgeChatDismissZone | null }

/** The page's composer bounds on their way to the iOS view, and that view's keyboard drag on its way back. */
export function useShellChatDismissZone(sessionId: string | null) {
  const [held, setHeld] = useState<SessionZone | null>(null)
  const dragging = useRef(false)

  const hold = useCallback((from: string, zone: BridgeChatDismissZone | null) => {
    setHeld((current) =>
      current?.sessionId === from && sameChatDismissZone(current.zone, zone)
        ? current
        : { sessionId: from, zone }
    )
  }, [])

  const setDragging = useCallback((active: boolean) => {
    dragging.current = active
    setInteractiveKeyboardDragActive(active)
  }, [])

  // The view goes with its session and may not get to report its drag over; a client swap keeps both.
  useLayoutEffect(
    () => () => {
      if (sessionId !== null && dragging.current) {
        setDragging(false)
      }
    },
    [sessionId, setDragging]
  )

  if (Platform.OS !== 'ios') {
    return { hold: undefined, viewProps: undefined }
  }
  const viewProps: Partial<OrcaMobileWebShellViewProps> = {
    chatDismissZone: held !== null && held.sessionId === sessionId ? held.zone : null,
    onInteractiveKeyboardDragChange: (event) => setDragging(event.nativeEvent.active)
  }
  return { hold, viewProps }
}
