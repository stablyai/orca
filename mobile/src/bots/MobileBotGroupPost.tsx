import {
  phoneRowHasPeerLine,
  type BotGroupRoomRow
} from '../../../src/shared/bots/groups/bot-group-room-order'
// One post in a group room: the owner's message or a member's request line, the turns it started, and
// its questions to bots on paired computers.
import {
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps
} from 'react'
import { Pressable, Text, View } from 'react-native'
import { botGroupMentionDisplayText } from '../../../src/shared/bots/groups/bot-group-mention-prose'
import { botGroupOwnerMessageBlocks } from '../../../src/shared/bots/groups/bot-group'
import {
  isImageRefBlock,
  type NativeChatMessage
} from '../../../src/shared/native-chat/native-chat-types'
import { stripSentImagePromptMarkers } from '../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatOpenFileContext } from '../session/native-chat/links/mobile-native-chat-open-file-context'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import {
  chatMetaType,
  stylesSheet as messageStylesSheet
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { MobileNativeChatDeliveryNotice } from '../session/native-chat/transcript/notices/MobileNativeChatDeliveryNotice'
import { pressedStyle, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PendingBotGroupPost } from './bot-group-pending-posts'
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
import { MobileBotGroupLandedContext } from './use-mobile-bot-group-post-landing'
import type { RoomSessionUpdates } from './MobileBotGroupReader'
import type { PendingBotGroupPostActions } from './use-mobile-bot-group-send'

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

function MobileBotGroupUnsentLine({
  post,
  actions,
  fontScale
}: {
  post: PendingBotGroupPost
  actions: PendingBotGroupPostActions
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={[styles.unsent, styles.ownerTime]}>
      <MobileNativeChatDeliveryNotice
        notice={{
          text: t('chat.sharedHeld.notSent', 'Not sent'),
          waiting: false,
          onSendAgain: () => actions.sendAgain(post)
        }}
        fontScale={fontScale}
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => actions.edit(post)}
        style={({ pressed }) => [styles.edit, pressed && pressedStyle]}
      >
        <Text style={[styles.editText, chatMetaType(fontScale)]}>{t('common.edit', 'Edit')}</Text>
      </Pressable>
    </View>
  )
}

export function MobileBotGroupPost({
  message,
  pending,
  pendingActions,
  waitsFor,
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
  /** Set until the room lists the post. */
  pending?: PendingBotGroupPost
  pendingActions: PendingBotGroupPostActions
  /** The computer a pending post goes out to once it is back; null while it answers. */
  waitsFor: string | null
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
  const t = useMobileTranslation()
  const [userMessageOpen, setUserMessageOpen] = useState(false)
  const toggleUserMessage = useCallback(() => setUserMessageOpen((open) => !open), [])
  const edit = useMobileBotGroupPostMark(message.id)?.edit?.text
  const landed = useContext(MobileBotGroupLandedContext) === message.id
  // The phone's own pictures stay up as the post is listed, so its photos don't load again.
  const [previews] = useState(() => pending?.images.map(({ previewUri }) => previewUri))
  // Memoized on the message and its edit so pinch-zoom fontScale steps never rescan text or rebuild blocks.
  const ownerPost = useMemo(() => {
    if (message.author.kind !== 'owner') {
      return null
    }
    const text = stripSentImagePromptMarkers(edit ?? message.text, message.images?.length ?? 0)
    const original: NativeChatMessage = {
      id: message.id,
      role: 'user',
      blocks: withPreviews(botGroupOwnerMessageBlocks({ ...message, text }), previews),
      timestamp: message.createdAt,
      source: 'transcript',
      ...(message.automationRun ? { automationRun: message.automationRun } : {})
    }
    return { message: original, groupPostText: botGroupMentionDisplayText(text) }
  }, [message, edit, previews])
  return (
    <View
      ref={(view) => (view ? jump.drawn(message.id, view) : undefined)}
      style={landed ? styles.landed : undefined}
    >
      {message.detached ? null : ownerPost ? (
        <ArrivalFade animate={pending?.failed === false}>
          <View style={styles.owner}>
            <MobileNativeChatMessage
              {...ownerPost}
              fontScale={fontScale}
              userMessageOpen={userMessageOpen}
              onToggleUserMessage={toggleUserMessage}
              withoutMeta
            />
            {pending?.failed ? (
              <MobileBotGroupUnsentLine
                post={pending}
                actions={pendingActions}
                fontScale={fontScale}
              />
            ) : pending && waitsFor ? (
              <View style={styles.ownerTime}>
                <MobileNativeChatDeliveryNotice
                  notice={{
                    text: t('chat.offlineQueue.waitingFor', 'Sends when {{host}} is back', {
                      host: waitsFor
                    }),
                    waiting: true
                  }}
                  fontScale={fontScale}
                />
              </View>
            ) : (
              // A room is read later, so your own posts keep their time, as the bots' turns do.
              <View style={[messageStyles.meta, styles.ownerTime]}>
                <MobileNativeChatMessageTime timestamp={message.createdAt} fontScale={fontScale} />
                {pending ? null : (
                  <MobileBotGroupPostMenuButton
                    postId={message.id}
                    editText={message.automationRun || message.command ? undefined : message.text}
                  />
                )}
              </View>
            )}
            <MobileBotGroupPostMarks postId={message.id} alignEnd fontScale={fontScale} />
          </View>
        </ArrivalFade>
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

function withPreviews(
  blocks: NativeChatMessage['blocks'],
  previews: readonly string[] | undefined
): NativeChatMessage['blocks'] {
  let at = 0
  return blocks.map((block) => {
    const url = isImageRefBlock(block) ? previews?.[at++] : undefined
    return url ? { ...block, url } : block
  })
}

const stylesSheet = themedStyleSheet((colors) => ({
  owner: { paddingTop: spacing.lg },
  landed: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.surface,
    outlineWidth: 1,
    outlineColor: colors.borderSubtle,
    outlineStyle: 'solid'
  },
  ownerTime: {
    alignSelf: 'flex-end',
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md
  },
  unsent: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  // The page ignores hitSlop, so the target is real padding around the word.
  edit: { paddingVertical: spacing.sm, marginVertical: -spacing.sm },
  editText: { color: colors.textPrimary, fontWeight: '500' }
}))
