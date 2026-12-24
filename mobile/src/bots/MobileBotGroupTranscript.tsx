import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, Text, type ScrollViewInstance } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import {
  MobileNativeChatPinchZoom,
  useMobileNativeChatPinchGesture
} from '../session/native-chat/transcript/viewport/mobile-native-chat-pinch-zoom'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { typography } from '../theme/mobile-theme'
import {
  distanceFromTail,
  useMobileNativeChatTailFollow
} from '../session/native-chat/transcript/viewport/use-mobile-native-chat-tail-follow'
import { MobileNativeChatFloatingControls } from '../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import { MobileNativeChatEmptyStateView } from '../session/native-chat/transcript/viewport/MobileNativeChatEmptyStateView'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { BotGroupTranscript } from '../../../src/shared/bots/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { MobileBotGroupReaderContext } from './mobile-bot-group-reader-context'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import type { Translate } from '../i18n/mobile-i18n'
import { useThemedStyles } from '../theme/themed-styles'

const READER_SCROLL_MS = 300
const EMPTY_FACES = 34
/** Names an empty room lists before "and N more". */
const NAMED = 3

/** "A, B and C", or "A, B, C and 2 more". */
function memberNames(members: readonly { name: string }[], t: Translate): string {
  const names = members.map((member) => member.name)
  const listed = names.length > NAMED ? names.slice(0, NAMED) : names.slice(0, -1)
  const last =
    names.length > NAMED
      ? t('bots.groups.moreCount', '{{count}} more', { count: names.length - NAMED })
      : names.at(-1)
  return listed.length === 0
    ? (last ?? '')
    : t('bots.groups.andNames', '{{names}} and {{last}}', { names: listed.join(', '), last })
}

export function MobileBotGroupTranscript({
  client,
  roomId,
  data,
  members,
  onLoadEarlier,
  children
}: {
  client: RpcClient
  /** The group's id for its original room, a thread's id for that thread. */
  roomId: string
  data: BotGroupTranscript | null
  /** Who is in the room, for its empty state. */
  members: readonly { id: string; name: string; avatar: MobileBotAvatarSource }[]
  onLoadEarlier?: () => void
  children: (fontScale: number) => ReactNode
}) {
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()
  const hasItems = Boolean(data?.messages.length)
  const [following, setFollowing] = useState(true)
  const tail = useMobileNativeChatTailFollow({
    scopeKey: roomId,
    hasItems,
    onFollowingChange: setFollowing
  })
  const { releaseFollow } = tail
  const { isFollowing } = tail.pageListProps
  // An open discussion holds the follow. Once none is open, a reader back at the end is followed
  // to it again, if the first one opened had stopped that.
  const held = useRef({ open: 0, resumes: false })
  const holdTail = useCallback(() => {
    held.current.open += 1
    held.current.resumes ||= isFollowing()
    releaseFollow()
    return () => {
      held.current.open -= 1
    }
  }, [isFollowing, releaseFollow])
  const reader = useMemo(() => ({ away: !following, holdTail }), [following, holdTail])
  const attach = tail.listProps.ref
  // Where the view last was, to place its end again when the room grows without a scroll.
  const view = useRef({ offset: 0, height: 0 })
  // The page's ScrollView reports no drags, so a scroll right after the reader's touch is theirs.
  const readerAt = useRef(0)
  const noteReader = () => {
    readerAt.current = Date.now()
  }
  const ref = useCallback(
    (scroll: ScrollViewInstance | null) =>
      attach(
        scroll
          ? {
              scrollToEnd: (options) => scroll.scrollToEnd(options),
              scrollToOffset: ({ offset, animated }) => scroll.scrollTo({ y: offset, animated })
            }
          : null
      ),
    [attach]
  )
  const folderId = data?.group.folderWorkspaceId
  const conversation = useMemo(() => ({ surfaceId: `group:${roomId}`, sessionId: null }), [roomId])
  const imageSource = useMemo(
    () => (folderId ? { client, worktreeId: folderWorkspaceKey(folderId) } : undefined),
    [client, folderId]
  )
  // Memoized so local tail-follow state changes on scroll never rebuild loaded posts.
  const renderedPosts = useMemo(() => children(fontScale), [children, fontScale])
  // A loaded room with no messages yet: who is in it, its name, and their names, as an empty chat shows.
  if (data?.messages.length === 0) {
    return (
      <MobileNativeChatEmptyStateView
        picture={<MobileBotFaceStack faces={members} slot={EMPTY_FACES} />}
        copy={{
          title:
            roomId === data.group.id
              ? data.group.name
              : t('bots.groups.newThread', 'New thread in {{name}}', { name: data.group.name }),
          // The bots list may not have loaded yet; no names is better than " are here."
          subtitle:
            members.length > 0
              ? t('bots.groups.membersHere', '{{names}} are here.', {
                  names: memberNames(members, t),
                  count: members.length
                })
              : ''
        }}
      />
    )
  }
  return (
    <MobileNativeChatRowOverlaysHost
      conversation={conversation}
      imageSource={imageSource}
      linkOpenMode="ask"
    >
      <GestureHandlerRootView style={styles.grow}>
        <MobileNativeChatPinchZoom gesture={pinchGesture}>
          <ScrollView
            ref={ref}
            keyboardShouldPersistTaps="handled"
            style={styles.grow}
            contentContainerStyle={styles.transcript}
            onContentSizeChange={(width, height) => {
              tail.pinToTailAfterContentResize(width, height)
              // A discussion opened by hand pushes the end away under a reader who stays put.
              if (!isFollowing()) {
                const { offset, height: shown } = view.current
                const fromEnd = height - offset - shown
                const { open, resumes } = held.current
                tail.pageListProps.onEndDistance(fromEnd, resumes && open === 0 && fromEnd <= 1)
              }
              if (isFollowing()) {
                held.current.resumes = false
              }
            }}
            onLayout={(event) => {
              view.current.height = event.nativeEvent.layout.height
              tail.pinToTail(event)
            }}
            onScroll={({ nativeEvent }) => {
              view.current = {
                offset: nativeEvent.contentOffset.y,
                height: nativeEvent.layoutMeasurement.height
              }
              if (Platform.OS === 'web') {
                const byReader = Date.now() - readerAt.current < READER_SCROLL_MS
                // A fling runs on after the touch, and only a followed end scrolls the page itself.
                if (byReader && !isFollowing()) {
                  noteReader()
                }
                tail.pageListProps.onEndDistance(distanceFromTail(nativeEvent), byReader)
              } else {
                tail.recordScrollMetrics(nativeEvent)
              }
            }}
            onTouchMove={noteReader}
            onScrollBeginDrag={tail.beginUserScroll}
            onScrollEndDrag={tail.endUserDrag}
            onMomentumScrollBegin={tail.beginMomentum}
            onMomentumScrollEnd={tail.endMomentum}
            scrollEventThrottle={32}
          >
            {data?.hasEarlier && onLoadEarlier ? (
              <Pressable accessibilityRole="button" onPress={onLoadEarlier}>
                <Text style={[styles.notice, scaledType(typography.metaSize, fontScale, 4)]}>
                  {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
                </Text>
              </Pressable>
            ) : null}
            <MobileBotGroupReaderContext value={reader}>
              {renderedPosts}
            </MobileBotGroupReaderContext>
          </ScrollView>
        </MobileNativeChatPinchZoom>
        <MobileNativeChatFloatingControls
          showJumpToTail={tail.showJumpToTail}
          onJumpToTail={tail.jumpToTail}
        />
      </GestureHandlerRootView>
    </MobileNativeChatRowOverlaysHost>
  )
}
