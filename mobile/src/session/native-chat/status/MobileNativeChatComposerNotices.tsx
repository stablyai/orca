import type { ComponentProps } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { useThemedStyles } from '../../../theme/themed-styles'
import { stylesSheet } from '../mobile-native-chat-view-styles'
import { MobileNativeChatNoticeRow } from '../transcript/notices/MobileNativeChatNoticeRow'
import { MobileNativeChatInputLockStatus } from '../composer/field/MobileNativeChatInputLockStatus'
import { MobileNativeChatSendErrorBanner } from './MobileNativeChatSendErrorBanner'
import type { MobileNativeChatAgentNotice } from './mobile-native-chat-agent-presence-copy'

/** What the composer says about the chat right now: its lock or agent, a failed start, a failed send. */
export function MobileNativeChatComposerNotices({
  lock,
  agentNotice,
  startFailure,
  sendError,
  fontScale
}: {
  lock: ComponentProps<typeof MobileNativeChatInputLockStatus>
  agentNotice: MobileNativeChatAgentNotice | null
  startFailure: NativeChatMessage | null
  sendError: ComponentProps<typeof MobileNativeChatSendErrorBanner>
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <MobileNativeChatInputLockStatus {...lock} agentNotice={agentNotice} />
      {startFailure ? (
        <View style={styles.startFailure} accessibilityLiveRegion="polite">
          <MobileNativeChatNoticeRow
            blocks={startFailure.blocks}
            cardId={startFailure.id}
            fontScale={fontScale}
          />
        </View>
      ) : null}
      <MobileNativeChatSendErrorBanner {...sendError} />
    </>
  )
}
