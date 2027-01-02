import { useMemo } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { useMobileTuiAgentLabel } from '../agents/use-mobile-tui-agent-label'
import { stylesSheet } from '../session/native-chat/mobile-native-chat-view-styles'
import { MobileNativeChatNoticeRow } from '../session/native-chat/transcript/notices/MobileNativeChatNoticeRow'
import { MobileNativeChatNoticeContext } from '../session/native-chat/transcript/notices/mobile-native-chat-notice-context'
import { useThemedStyles } from '../theme/themed-styles'

/** Each member's failed start above the room's composer, as its own chat says it, under its name. */
export function MobileBotGroupStartFailures({
  members,
  failures,
  fontScale
}: {
  members: readonly { sessionId: string; name: string | undefined; agent: string }[]
  failures: ReadonlyMap<string, NativeChatMessage>
  fontScale: number
}): React.JSX.Element[] {
  return members.flatMap(({ sessionId, name, agent }) => {
    const failure = failures.get(sessionId)
    return failure
      ? [<StartFailure key={sessionId} {...{ failure, name, agent, fontScale }} />]
      : []
  })
}

function StartFailure({
  failure,
  name,
  agent,
  fontScale
}: {
  failure: NativeChatMessage
  name: string | undefined
  agent: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const agentName = useMobileTuiAgentLabel(agent)
  const names = useMemo(
    () => ({
      hostName: null,
      ...(agent ? { agent } : {}),
      agentName,
      view: 'group' as const
    }),
    [agent, agentName]
  )
  return (
    <View style={styles.startFailure} accessibilityLiveRegion="polite">
      <MobileNativeChatNoticeContext.Provider value={names}>
        <MobileNativeChatNoticeRow
          blocks={failure.blocks}
          cardId={failure.id}
          fontScale={fontScale}
          speaker={name}
        />
      </MobileNativeChatNoticeContext.Provider>
    </View>
  )
}
