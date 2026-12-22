import type { BotGroupRoomRow } from '../../../src/shared/bots/bot-group-room-order'
// One post in a group room: the owner's message or a member's request line, the turns it started, and
// its questions to bots on paired computers.
import { useMemo } from 'react'
import { View, type LayoutRectangle } from 'react-native'
import { botGroupOwnerMessageBlocks } from '../../../src/shared/bots/bot-group'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { stripSentImagePromptMarkers } from '../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import { stylesSheet as messageStylesSheet } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotGroupPeerRequestLine } from './MobileBotGroupPeerRequestLine'
import { MobileBotGroupRemoteAsk } from './MobileBotGroupRemoteAsk'
import { MobileBotGroupTurn } from './MobileBotGroupTurns'
import type { MobileBotGroupSession } from './MobileBotGroupReader'

export function MobileBotGroupPost({
  message,
  onPostLayout,
  client,
  hostKey,
  visible = true,
  botFolderById,
  sessions,
  fontScale,
  onStop,
  onReply
}: {
  message: BotGroupRoomRow
  onPostLayout?: (id: string, box: LayoutRectangle) => void
  client: RpcClient
  hostKey?: string
  visible?: boolean
  botFolderById: ReadonlyMap<string, string | undefined>
  sessions: ReadonlyMap<string, MobileBotGroupSession>
  fontScale: number
  onStop: (botId: string) => void
  onReply: (botId: string) => void
}) {
  const messageStyles = useThemedStyles(messageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  // Memoized on message alone so pinch-zoom fontScale steps never rescan text or rebuild blocks.
  const ownerMessage = useMemo<NativeChatMessage | null>(() => {
    if (message.author.kind !== 'owner') {
      return null
    }
    return {
      id: message.id,
      role: 'user',
      // The photos show under the words, so the [Image #N] the send wrote go, as on desktop.
      blocks: botGroupOwnerMessageBlocks({
        ...message,
        text: stripSentImagePromptMarkers(message.text, message.images?.length ?? 0)
      }),
      timestamp: message.createdAt,
      source: 'transcript',
      ...(message.automationRun ? { automationRun: message.automationRun } : {})
    }
  }, [message])
  return (
    <View
      onLayout={
        ownerMessage && onPostLayout
          ? (event) => onPostLayout(message.id, event.nativeEvent.layout)
          : undefined
      }
    >
      {message.detached ? null : ownerMessage ? (
        <View style={styles.owner}>
          <MobileNativeChatMessage message={ownerMessage} fontScale={fontScale} withoutMeta />
          {/* A room is read later, so your own posts keep their time, as the bots' turns do. */}
          <View style={[messageStyles.meta, styles.ownerTime]}>
            <MobileNativeChatMessageTime timestamp={message.createdAt} fontScale={fontScale} />
          </View>
        </View>
      ) : message.fromItems && message.turns.length === 1 ? null : (
        <MobileBotGroupPeerRequestLine message={message} fontScale={fontScale} />
      )}
      {message.turns.map((turn) => (
        <MobileBotGroupTurn
          key={turn.operationId}
          groupId={message.groupId}
          threadId={message.threadId}
          turn={turn}
          line={message.fromItems && message.turns.length === 1 ? message : undefined}
          detached={message.detached}
          client={client}
          hostKey={hostKey}
          visible={visible}
          folderId={botFolderById.get(turn.botId)}
          session={sessions.get(turn.sessionId)}
          fontScale={fontScale}
          onStop={() => onStop(turn.botId)}
          onReply={() => onReply(turn.botId)}
        />
      ))}
      {message.remoteAsks?.map((ask) => (
        <MobileBotGroupRemoteAsk key={ask.requestId} ask={ask} fontScale={fontScale} />
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  owner: { paddingTop: spacing.lg },
  ownerTime: {
    alignSelf: 'flex-end',
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md
  }
}))
