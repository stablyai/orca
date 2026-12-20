import { Activity, memo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import { MobileNativeChatFollowUp, useMobileFollowUpDrafts } from './MobileNativeChatFollowUp'
import { MobileNativeChatTerminalOutput } from './MobileNativeChatTerminalOutput'
import { useRouteShown } from '../../navigation/route-shown'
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
  props: MobileNativeChatOverlayProps & {
    terminalOutputHandle?: string | null
    activeTab?: MobileSessionTab | null
    clientId?: string | null
  }
): React.JSX.Element | null {
  const shown = props.controller.showNativeChat
  const routeShown = useRouteShown()
  const followUps = useMobileFollowUpDrafts()
  const [mounted, setMounted] = useState(shown)
  if (shown && !mounted) {
    setMounted(true)
  }
  const { terminalOutputHandle, hostId, imageSource } = props
  const footer = props.controller.guardedTerminalChat ? (
    <MobileNativeChatFollowUp
      followUps={followUps}
      tab={props.activeTab}
      clientId={props.clientId}
      hostId={hostId}
      source={imageSource}
      terminal={terminalOutputHandle}
      connected={props.connState === 'connected'}
    />
  ) : undefined
  const output =
    terminalOutputHandle && hostId && imageSource ? (
      <MobileNativeChatTerminalOutput
        key={terminalOutputHandle}
        conversation={shown}
        hostId={hostId}
        source={imageSource}
        terminal={terminalOutputHandle}
        connected={props.connState === 'connected'}
      />
    ) : null
  if (!mounted && !shown && !output) {
    return null
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {!shown && output}
      {!shown && output && footer}
      {mounted || shown ? (
        <Activity mode={shown && routeShown ? 'visible' : 'hidden'}>
          <FrozenWhenHiddenOverlayContent
            {...props}
            terminalOutput={output}
            terminalFooter={footer}
            hidden={!shown || !routeShown}
          />
        </Activity>
      ) : null}
    </View>
  )
}
