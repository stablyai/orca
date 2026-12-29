import {
  phoneRowHasPeerLine,
  type BotGroupRoomRow
} from '../../../src/shared/bots/groups/bot-group-room-order'
// One post in a group room: the owner's message or a member's request line, the turns it started, and
// its questions to bots on paired computers.
import { useCallback, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { View } from 'react-native'
import { botGroupMentionDisplayText } from '../../../src/shared/bots/groups/bot-group-mention-prose'
import { botGroupOwnerMessageBlocks } from '../../../src/shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { stripSentImagePromptMarkers } from '../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { MobileNativeChatOpenFileContext } from '../session/native-chat/links/mobile-native-chat-open-file-context'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import { stylesSheet as messageStylesSheet } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotGroupPeerRequestLine } from './MobileBotGroupPeerRequestLine'
import {
  MobileBotGroupQuotedQuestion,
  type MobileBotGroupFaces
} from './MobileBotGroupQuotedQuestion'
import type { MobileBotGroupQuestionJump } from './use-mobile-bot-group-question-jump'
import { MobileBotGroupRemoteAsk } from './MobileBotGroupRemoteAsk'
import { MobileBotGroupTurn } from './MobileBotGroupTurns'
import {
  MobileBotGroupPostedRow,
  MobileBotGroupPostMarks,
  MobileBotGroupPostMenuButton
} from './MobileBotGroupPostMarks'
import { useMobileBotGroupPostMark } from './use-mobile-bot-group-marks'
import type { RoomSessionUpdates } from './MobileBotGroupReader'

function MobileBotGroupLiveTurn({
  updates,
  onOpenFile,
  ...props
}: Omit<ComponentProps<typeof MobileBotGroupTurn>, 'session'> & {
  updates: RoomSessionUpdates
  onOpenFile: (botId: string, path: string) => void
}) {
  const id = props.turn.sessionId
  const subscribe = useCallback(
    (notify: () => void) => updates.subscribeKey(id, notify),
    [updates, id]
  )
  const read = () => updates.read(id)
  const session = useSyncExternalStore(subscribe, read, read)
  const { botId } = props.turn
  const listed = props.folderId !== undefined
  const openFile = useMemo(
    () => (listed ? (path: string) => onOpenFile(botId, path) : undefined),
    [listed, onOpenFile, botId]
  )
  return (
    <MobileNativeChatOpenFileContext value={openFile}>
      <MobileBotGroupTurn {...props} session={session} />
    </MobileNativeChatOpenFileContext>
  )
}

export function MobileBotGroupPost({
  message,
  client,
  hostKey,
  visible = true,
  botFolderById,
  updates,
  fontScale,
  faces,
  jump,
  onStop,
  onReply,
  onOpenFile
}: {
  message: BotGroupRoomRow
  client: RpcClient
  hostKey?: string
  visible?: boolean
  botFolderById: ReadonlyMap<string, string | undefined>
  updates: RoomSessionUpdates
  fontScale: number
  faces: MobileBotGroupFaces
  jump: MobileBotGroupQuestionJump
  onStop: (botId: string) => void
  onReply: (botId: string) => void
  onOpenFile: (botId: string, path: string) => void
}) {
  const messageStyles = useThemedStyles(messageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const [userMessageOpen, setUserMessageOpen] = useState(false)
  const toggleUserMessage = useCallback(() => setUserMessageOpen((open) => !open), [])
  const edit = useMobileBotGroupPostMark(message.id)?.edit?.text
  // Memoized on the message and its edit so pinch-zoom fontScale steps never rescan text or rebuild blocks.
  const ownerPost = useMemo(() => {
    if (message.author.kind !== 'owner') {
      return null
    }
    const text = stripSentImagePromptMarkers(edit ?? message.text, message.images?.length ?? 0)
    const original: NativeChatMessage = {
      id: message.id,
      role: 'user',
      blocks: botGroupOwnerMessageBlocks({ ...message, text }),
      timestamp: message.createdAt,
      source: 'transcript',
      ...(message.automationRun ? { automationRun: message.automationRun } : {})
    }
    return { message: original, groupPostText: botGroupMentionDisplayText(text) }
  }, [message, edit])
  return (
    <View ref={(view) => (view ? jump.drawn(message.id, view) : undefined)}>
      {message.detached ? null : ownerPost ? (
        <View style={styles.owner}>
          <MobileNativeChatMessage
            {...ownerPost}
            fontScale={fontScale}
            userMessageOpen={userMessageOpen}
            onToggleUserMessage={toggleUserMessage}
            withoutMeta
          />
          {/* A room is read later, so your own posts keep their time, as the bots' turns do. */}
          <View style={[messageStyles.meta, styles.ownerTime]}>
            <MobileNativeChatMessageTime timestamp={message.createdAt} fontScale={fontScale} />
            <MobileBotGroupPostMenuButton
              postId={message.id}
              editText={message.automationRun || message.command ? undefined : message.text}
            />
          </View>
          <MobileBotGroupPostMarks postId={message.id} alignEnd fontScale={fontScale} />
        </View>
      ) : message.posted ? (
        <MobileBotGroupPostedRow message={message} fontScale={fontScale} />
      ) : phoneRowHasPeerLine(message) ? (
        <MobileBotGroupPeerRequestLine message={message} fontScale={fontScale} />
      ) : null}
      {message.turns.map((turn) => (
        <MobileBotGroupLiveTurn
          key={turn.operationId}
          groupId={message.groupId}
          threadId={message.threadId}
          turn={turn}
          line={message.fromItems && message.turns.length === 1 ? message : undefined}
          detached={message.detached}
          question={message.question}
          faces={faces}
          jump={jump}
          client={client}
          hostKey={hostKey}
          visible={visible}
          folderId={botFolderById.get(turn.botId)}
          updates={updates}
          fontScale={fontScale}
          onStop={onStop}
          onReply={onReply}
          onOpenFile={onOpenFile}
        />
      ))}
      {message.remoteAsks?.map((ask) => (
        <MobileBotGroupRemoteAsk key={ask.requestId} ask={ask} fontScale={fontScale}>
          {message.question ? (
            <MobileBotGroupQuotedQuestion
              question={message.question}
              faces={faces}
              fontScale={fontScale}
              onOpen={jump.open}
            />
          ) : null}
        </MobileBotGroupRemoteAsk>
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
