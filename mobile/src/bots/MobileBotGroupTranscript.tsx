import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type Ref
} from 'react'
import {
  Platform,
  ScrollView,
  View,
  type HostInstance,
  type ViewStyle,
  type ScrollViewInstance
} from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  MobileNativeChatPinchZoom,
  useMobileNativeChatPinchGesture
} from '../session/native-chat/transcript/viewport/mobile-native-chat-pinch-zoom'
import { mobileNativeChatListHeader } from '../session/native-chat/transcript/viewport/mobile-native-chat-list-header'
import { stylesSheet as chatStylesSheet } from '../session/native-chat/mobile-native-chat-view-styles'
import type { OlderPagePhase } from '../session/native-chat/transcript/ingestion/use-mobile-older-page-loader'
import {
  distanceFromTail,
  useMobileNativeChatTailFollow
} from '../session/native-chat/transcript/viewport/use-mobile-native-chat-tail-follow'
import { MobileNativeChatLeaveTailContext } from '../session/native-chat/transcript/viewport/mobile-native-chat-leave-tail-context'
import { MobileNativeChatFloatingControls } from '../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import { MobileNativeChatEmptyStateView } from '../session/native-chat/transcript/viewport/MobileNativeChatEmptyStateView'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { BotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { registerStatusBarTapScroller } from '../platform/status-bar/status-bar-tap-scrollers'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { useBotGroupReadingPlace } from './bot-group-reading-place'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import {
  MobileBotGroupLandedContext,
  useMobileBotGroupPostLanding,
  type MobileBotGroupPostTarget
} from './use-mobile-bot-group-post-landing'
import { MobileBotGroupThreadRoot } from './MobileBotGroupThreadRoot'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import type { Translate } from '../i18n/mobile-i18n'
import {
  useMobileBotGroupQuestionJump,
  type LoadEarlier,
  type MobileBotGroupQuestionJump
} from './use-mobile-bot-group-question-jump'
import { useThemedStyles } from '../theme/themed-styles'

const READER_SCROLL_MS = 300
// `useBotGroupReadingPlace` keeps the reader's place, so the browser must not correct it too. RN Web passes
// it through to CSS; ViewStyle doesn't name it.
const roomScroller: ViewStyle & { overflowAnchor: 'none' } = { flex: 1, overflowAnchor: 'none' }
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

/** The post a thread was opened from. */
function threadRootPostId({ group }: BotGroupTranscript, roomId: string): string | undefined {
  return group.threads?.find((thread) => thread.id === roomId)?.rootPostId
}

type RoomRowsProps = {
  client: RpcClient
  /** The group's id for its original room, a thread's id for that thread. */
  roomId: string
  data: BotGroupTranscript
  /** The post the reader sent last: sending goes to the end. */
  sentId: string | undefined
  earlierPhase: OlderPagePhase
  onLoadEarlier: LoadEarlier
  rows: readonly BotGroupRoomRow[]
  /** The post to scroll to, as a link or search names it. */
  target: MobileBotGroupPostTarget | null
  onTargetSettled: (found: boolean) => void
  /** Marks the end of the newest row. */
  endRef: Ref<HostInstance>
  children: (fontScale: number, jump: MobileBotGroupQuestionJump) => ReactNode
}

export function MobileBotGroupTranscript({
  members,
  empty,
  ...room
}: RoomRowsProps & {
  /** The room has no posts, sent or still being sent. */
  empty: boolean
  /** Who is in the room, for its empty state. */
  members: readonly { id: string; name: string; avatar: MobileBotAvatarSource }[]
}) {
  const t = useMobileTranslation()
  const { data, roomId } = room
  // A search or link needs the rows, if only to find its post isn't among them.
  if (!empty || room.target || threadRootPostId(data, roomId)) {
    return <RoomRows key={roomId} {...room} />
  }
  // A loaded room with no messages yet: who is in it, its name, and their names, as an empty chat shows.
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

function RoomRows({
  client,
  roomId,
  data,
  sentId,
  earlierPhase,
  onLoadEarlier,
  rows,
  target,
  onTargetSettled,
  endRef,
  children
}: RoomRowsProps) {
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()
  const chatStyles = useThemedStyles(chatStylesSheet)
  const tail = useMobileNativeChatTailFollow({ scopeKey: roomId, hasItems: true })
  const { jumpToTail } = tail
  const attach = tail.listProps.ref
  // The page's ScrollView reports no drags, so a scroll right after the reader's touch is theirs.
  const readerAt = useRef(0)
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const rowsRef = useRef<HostInstance | null>(null)
  // Before the reading place, so sending from further up already counts as following.
  useLayoutEffect(() => {
    if (sentId !== undefined) {
      jumpToTail()
    }
  }, [sentId, jumpToTail])
  const { jump, cancel } = useMobileBotGroupQuestionJump(
    scrollRef,
    roomId,
    data,
    onLoadEarlier,
    tail.releaseFollow
  )
  const noteReader = () => {
    readerAt.current = Date.now()
    cancel()
  }
  const place = useBotGroupReadingPlace(
    scrollRef,
    rowsRef,
    tail.pageListProps.isFollowing,
    noteReader
  )
  const loadEarlier = () => void onLoadEarlier(place.current?.atRest)
  const loadEarlierNearTop = () => {
    if (data.hasEarlier && earlierPhase === 'idle' && place.current?.wantsEarlier()) {
      loadEarlier()
    }
  }
  // A page too short to scroll leaves the reader at the top, with no scroll to ask for the next.
  const onRoomDrawn = useEffectEvent(loadEarlierNearTop)
  useEffect(() => onRoomDrawn(), [data, earlierPhase])
  const byReader = (scroll: () => void) => () => {
    cancel()
    scroll()
  }
  const ref = useCallback(
    (scroll: ScrollViewInstance | null) => {
      scrollRef.current = scroll
      const node: unknown = Platform.OS === 'web' ? scroll?.getScrollableNode() : null
      if (node instanceof Object) {
        registerStatusBarTapScroller(node, {
          scrolling: () => {
            cancel()
            readerAt.current = Date.now()
          }
        })
      }
      attach(
        scroll
          ? {
              scrollToEnd: (options) => scroll.scrollToEnd(options),
              scrollToOffset: ({ offset, animated }) => scroll.scrollTo({ y: offset, animated })
            }
          : null
      )
    },
    [attach, cancel]
  )
  const landedId = useMobileBotGroupPostLanding({
    target,
    rows,
    hasEarlier: data.hasEarlier === true,
    onLoadEarlier: loadEarlier,
    onSettled: onTargetSettled,
    goTo: jump.open
  })
  const rootPostId = threadRootPostId(data, roomId)
  const folderId = data.group.folderWorkspaceId
  const conversation = useMemo(() => ({ surfaceId: `group:${roomId}`, sessionId: null }), [roomId])
  const imageSource = useMemo(
    () => (folderId ? { client, worktreeId: folderWorkspaceKey(folderId) } : undefined),
    [client, folderId]
  )
  // Memoized so local tail-follow state changes on scroll never rebuild loaded posts.
  const renderedPosts = useMemo(() => children(fontScale, jump), [children, fontScale, jump])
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
            style={roomScroller}
            contentContainerStyle={styles.transcript}
            onContentSizeChange={tail.pinToTailAfterContentResize}
            onLayout={tail.pinToTail}
            onScroll={(event) => {
              tail.recordScrollMetrics(event.nativeEvent)
              if (Platform.OS === 'web') {
                const fromEnd = distanceFromTail(event.nativeEvent)
                // A fling's last scroll comes long after the touch; one that reaches the end follows again.
                const byReader = Date.now() - readerAt.current < READER_SCROLL_MS || fromEnd <= 1
                tail.pageListProps.onEndDistance(fromEnd, byReader)
              }
              loadEarlierNearTop()
            }}
            onTouchMove={noteReader}
            onScrollBeginDrag={byReader(tail.beginUserScroll)}
            onScrollEndDrag={tail.endUserDrag}
            onMomentumScrollBegin={tail.beginMomentum}
            onMomentumScrollEnd={tail.endMomentum}
            scrollEventThrottle={32}
          >
            {rootPostId ? (
              <MobileBotGroupThreadRoot {...{ client, data, fontScale }} postId={rootPostId} />
            ) : null}
            {mobileNativeChatListHeader(data.hasEarlier, earlierPhase, loadEarlier, chatStyles, t)}
            <MobileNativeChatLeaveTailContext value={tail.onRowToggle}>
              <MobileBotGroupLandedContext value={landedId}>
                <View ref={rowsRef}>{renderedPosts}</View>
              </MobileBotGroupLandedContext>
            </MobileNativeChatLeaveTailContext>
            <View ref={endRef} />
          </ScrollView>
        </MobileNativeChatPinchZoom>
        <MobileNativeChatFloatingControls
          showJumpToTail={tail.showJumpToTail}
          onJumpToTail={byReader(tail.jumpToTail)}
        />
      </GestureHandlerRootView>
    </MobileNativeChatRowOverlaysHost>
  )
}
