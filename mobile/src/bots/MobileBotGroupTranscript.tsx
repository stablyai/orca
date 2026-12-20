import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  type LayoutRectangle,
  type ScrollViewInstance
} from 'react-native'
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
  isAtTail,
  type MobileScrollTailMetrics,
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
  children: (
    fontScale: number,
    onPostLayout?: (id: string, box: LayoutRectangle) => void
  ) => ReactNode
}) {
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()
  const hasItems = Boolean(data?.messages.length)
  const tail = useMobileNativeChatTailFollow({ scopeKey: roomId, hasItems })
  const hasHandoffs = useMemo(
    () =>
      Platform.OS !== 'web' && data?.messages.some((message) => message.id.startsWith('handoff:')),
    [data?.messages]
  )
  const scrollView = useRef<ScrollViewInstance | null>(null)
  const positions = useRef(new Map<string, LayoutRectangle>())
  const reading = useRef<{ id: string; offset: number } | null>(null)
  const { isFollowing } = tail.pageListProps
  useLayoutEffect(() => {
    positions.current.clear()
    reading.current = null
  }, [roomId])

  function rememberPost(metrics: MobileScrollTailMetrics) {
    // iOS emits momentum-end after our own scrollTo as well as after a gesture.
    if (!tail.scrollMayLoadEarlier()) {
      return
    }
    const { contentOffset, layoutMeasurement } = metrics
    reading.current = null
    if (!hasHandoffs || contentOffset.y <= 0 || isAtTail(metrics)) {
      return
    }
    // A handoff can move when it finishes. Keep the first visible user post stationary.
    for (const { id } of data?.messages ?? []) {
      const box = positions.current.get(id)
      if (
        box &&
        box.y + box.height > contentOffset.y &&
        box.y < contentOffset.y + layoutMeasurement.height
      ) {
        reading.current = { id, offset: contentOffset.y - box.y }
        break
      }
    }
  }

  const onPostLayout = useCallback(
    (id: string, box: LayoutRectangle) => {
      const previous = positions.current.get(id)
      positions.current.set(id, box)
      const saved = reading.current
      if (saved?.id === id && previous && previous.y !== box.y && !isFollowing()) {
        scrollView.current?.scrollTo({ y: Math.max(0, box.y + saved.offset), animated: false })
      }
    },
    [isFollowing]
  )
  const attach = tail.listProps.ref
  // The page's ScrollView reports no drags, so a scroll right after the reader's touch is theirs.
  const readerAt = useRef(0)
  const noteReader = () => {
    readerAt.current = Date.now()
  }
  const ref = useCallback(
    (scroll: ScrollViewInstance | null) => {
      scrollView.current = scroll
      attach(
        scroll
          ? {
              scrollToEnd: (options) => scroll.scrollToEnd(options),
              scrollToOffset: ({ offset, animated }) => scroll.scrollTo({ y: offset, animated })
            }
          : null
      )
    },
    [attach]
  )
  const folderId = data?.group.folderWorkspaceId
  const conversation = useMemo(() => ({ surfaceId: `group:${roomId}`, sessionId: null }), [roomId])
  const imageSource = useMemo(
    () => (folderId ? { client, worktreeId: folderWorkspaceKey(folderId) } : undefined),
    [client, folderId]
  )
  // Memoized so local tail-follow state changes on scroll never rebuild loaded posts.
  const renderedPosts = useMemo(
    () => children(fontScale, hasHandoffs ? onPostLayout : undefined),
    [children, fontScale, hasHandoffs, onPostLayout]
  )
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
            onContentSizeChange={tail.pinToTailAfterContentResize}
            onLayout={tail.pinToTail}
            onScroll={(event) =>
              Platform.OS === 'web'
                ? tail.pageListProps.onEndDistance(
                    distanceFromTail(event.nativeEvent),
                    Date.now() - readerAt.current < READER_SCROLL_MS
                  )
                : tail.recordScrollMetrics(event.nativeEvent)
            }
            onTouchMove={noteReader}
            onScrollToTop={() => {
              reading.current = null
            }}
            onScrollBeginDrag={() => {
              reading.current = null
              tail.beginUserScroll()
            }}
            onScrollEndDrag={(event) => {
              rememberPost(event.nativeEvent)
              tail.endUserDrag(event)
            }}
            onMomentumScrollBegin={() => {
              reading.current = null
              tail.beginMomentum()
            }}
            onMomentumScrollEnd={(event) => {
              rememberPost(event.nativeEvent)
              tail.endMomentum(event)
            }}
            scrollEventThrottle={32}
          >
            {data?.hasEarlier && onLoadEarlier ? (
              <Pressable accessibilityRole="button" onPress={onLoadEarlier}>
                <Text style={[styles.notice, scaledType(typography.metaSize, fontScale, 4)]}>
                  {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
                </Text>
              </Pressable>
            ) : null}
            {renderedPosts}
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
