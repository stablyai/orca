import { Activity, memo, useState } from 'react'
import { useRouteShown } from '../../navigation/route-shown'
import { MobileNativeChatAttentionRead } from './status/use-mobile-chat-attention-read'
import {
  MobileNativeChatOverlayContent,
  type MobileNativeChatOverlayProps
} from './MobileNativeChatOverlay'

// Freeze props while hidden so the starved lane never re-renders the hidden tree, without render-phase setState/ref mutation.
const FrozenWhenHiddenOverlayContent = memo(
  ({ hidden: _hidden, ...props }: MobileNativeChatOverlayProps & { hidden: boolean }) => (
    <MobileNativeChatOverlayContent {...props} />
  ),
  (_prev, next) => next.hidden
)

// Hide the last chat behind its terminal instead of unmounting it, so returning keeps its rows and parsed markdown.
// Under another screen too: a reply streaming into a covered chat lands in its state and draws on return.
export function MobileNativeChatOverlay(
  props: MobileNativeChatOverlayProps
): React.JSX.Element | null {
  const shown = props.controller.showNativeChat
  const routeShown = useRouteShown()
  const [mounted, setMounted] = useState(shown)
  if (shown && !mounted) {
    setMounted(true)
  }
  if (!mounted && !shown) {
    return null
  }
  return (
    <Activity mode={shown && routeShown ? 'visible' : 'hidden'}>
      <MobileNativeChatAttentionRead read={props.controller.nativeChatAttentionRead} />
      <FrozenWhenHiddenOverlayContent {...props} hidden={!shown || !routeShown} />
    </Activity>
  )
}
