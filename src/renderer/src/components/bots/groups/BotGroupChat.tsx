import { BotGroupStart } from './BotGroupChatStart'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botGroupReplyDraft } from '../../../../../shared/bots/groups/bot-group-mentions'
import { BotGroupTranscriptOwner, useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { useBotGroupTranscript } from './use-bot-group-transcript'
import { useBotGroupRoomRead } from './use-bot-group-room-read'
import {
  botGroupOwnerMessageBlocks,
  botGroupRoom,
  findBotGroupRoom,
  type BotGroupMessage
} from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupPostedReply } from '../../../../../shared/bots/groups/bot-group-schema'
import { requestNativeChatMessageReveal } from '../../native-chat/composer/reply/native-chat-reply-context'
import { NativeChatComposer } from '../../native-chat/composer/NativeChatComposer'
import { NativeChatPaneFileDropSurface } from '../../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { useBotGroupComposerRoom, useBotGroupRoomNotices } from './use-bot-group-composer-room'
import { botGroupPendingPostMessage } from './bot-group-pending-post'
import { useBotGroupComposerTransport } from './use-bot-group-composer-transport'
import { useBotTranscriptFollow } from '../chats/use-bot-transcript-follow'
import { NativeChatMentionNamesContext } from '../../native-chat/native-chat-markdown-mentions'
import { botGroupRoomTimeline } from '../../../../../shared/bots/groups/bot-group-room-order'
import { unaskedOwnerPostIds } from './BotGroupUnaskedLine'
import { NativeChatTranscriptColumn } from '../../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptViewport } from '../../native-chat/NativeChatTranscriptViewport'
import { useNativeChatViewState } from '../../native-chat/pane/ownership/native-chat-view-memory'
import {
  NativeChatDock,
  NativeChatDockTranscript
} from '../../native-chat/pane/dock/NativeChatDock'
import { useNativeChatSurface } from '../../native-chat/use-native-chat-surface'
import { BotGroupChatHeader } from './BotGroupChatHeader'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupSessionReader, useBotGroupSessions } from './BotGroupSessionReader'
import { useBotGroupReaders } from './use-bot-group-readers'
import { BotGroupMessageList, type BotGroupMessageListHandle } from './BotGroupMessageList'
import {
  BotGroupMessageRail,
  useBotGroupSendJumpGuard,
  type BotGroupMessageRailHandle
} from './BotGroupMessageRail'
import { botErrorText } from '../core/bot-presentation'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { nativeChatFindQuery } from '../../native-chat/viewport/find/native-chat-find-query'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { nativeChatUploadDeliveryNotice } from '../../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

const GroupComposer = memo(NativeChatComposer)
const EMPTY_MESSAGES: BotGroupMessage[] = []
const EMPTY_REPLIES: BotGroupPostedReply[] = []

export function BotGroupChat({
  roomId,
  tabId,
  isVisible,
  isFocusedGroup
}: {
  /** The room tab's entity: the group's id, or one of its threads'. */
  roomId: string
  tabId: string
  isVisible: boolean
  isFocusedGroup: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const groups = useBotGroups()
  const place = findBotGroupRoom(groups, roomId)
  const placeGroup = place?.group
  const threadId = place?.threadId
  // Thread rooms derive a `{ ...group, members }` view; memoize so `readers` stays stable while transcript data is loading.
  const found = useMemo(
    () => (placeGroup ? botGroupRoom(placeGroup, threadId) : undefined),
    [placeGroup, threadId]
  )
  const roomName = placeGroup ? botGroupRoomLabel(placeGroup, threadId) : undefined
  useEffect(() => {
    if (roomName) {
      useAppStore.getState().setTabLabel(tabId, roomName)
    }
  }, [tabId, roomName])
  const bots = useBots()

  const { notices, setError } = useBotGroupRoomNotices(placeGroup)
  const { sessions, report } = useBotGroupSessions()
  const { data, apply, loadEarlier, loadEarlierUntil, stopLoading } = useBotGroupTranscript(
    place?.group,
    threadId,
    isVisible,
    setError
  )
  const group = data?.group ?? found
  const fileContexts = useBotGroupFileContexts(bots, group, tabId)
  const roomContext = (group && fileContexts.get(group.id)) ?? null
  useBotGroupRoomRead(group?.folderWorkspaceId, isVisible)
  const loaded = data?.messages ?? EMPTY_MESSAGES
  const messages = useMemo(
    () => botGroupRoomTimeline(loaded, data?.replies, data?.hasEarlier),
    [loaded, data?.replies, data?.hasEarlier]
  )
  const unaskedOwnerIds = useMemo(() => unaskedOwnerPostIds(loaded), [loaded])
  const readers = useBotGroupReaders(group, bots, messages)
  const roomScope = `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`
  const { room, mentionNames, recipientId, localBots } = useBotGroupComposerRoom(
    roomScope,
    group,
    bots,
    (group) => apply({ kind: 'group', group: botGroupRoom(group, threadId) })
  )
  const chosenId = group?.members.find((member) => member.botId === recipientId)?.sessionId
  const chosen = chosenId ? sessions.get(chosenId) : undefined
  const composerRef = useRef<NativeChatComposerHandle>(null)
  const working =
    group?.members.some((member) => sessions.get(member.sessionId)?.isWorking) ?? false
  const [rows] = useState(() => new BotGroupTranscriptRows())
  const messageListRef = useRef<BotGroupMessageListHandle>(null)
  const messageRailRef = useRef<BotGroupMessageRailHandle>(null)
  const [railJumpPending, setRailJumpPending] = useState(false)
  const ownerRows = useMemo(
    () =>
      new Map(
        messages.flatMap((message): [string, NativeChatMessage][] =>
          message.author.kind === 'owner'
            ? [
                [
                  message.id,
                  {
                    id: message.id,
                    role: 'user',
                    blocks: botGroupOwnerMessageBlocks(message),
                    timestamp: message.createdAt,
                    source: 'transcript',
                    ...(message.automationRun ? { automationRun: message.automationRun } : {})
                  }
                ]
              ]
            : []
        )
      ),
    [messages]
  )
  const ownerRowList = useMemo(() => [...ownerRows.values()], [ownerRows])
  useBotGroupTranscriptRows(rows, 'room', ownerRowList)
  const revealRow = useRef<((messageId: string) => boolean) | null>(null)
  const follow = useBotTranscriptFollow({
    rows,
    revealRow,
    onReaderScroll: stopLoading,
    itemCount: messages.reduce(
      (count, message) =>
        count +
        1 +
        message.turns.length +
        (message.remoteAsks?.filter((ask) => ask.reply).length ?? 0),
      0
    ),
    isWorking: working,
    isVisible,
    disableReaderAnchor: true
  })
  const roomLinkContext = roomContext?.fileLinkContext ?? null
  const linkContextFor = useBotGroupLinkContextFor(fileContexts, roomLinkContext)
  const surface = useNativeChatSurface({
    tabId,
    sessionId: roomScope,
    isVisible,
    isFocusedGroup,
    composerRef,
    transcriptRef: follow.transcriptRef,
    fileLinkContext: roomLinkContext,
    composerReady: Boolean(group),
    conversationShown: messages.length > 0,
    menu: {
      showTerminalPaneActions: false,
      fileLinkContext: linkContextFor
    },
    sessionHistory: 'workspace'
  })
  const { onLinkClick } = surface
  const { scrollRef } = follow
  const openQuestion = useCallback(
    (messageId: string, focus: boolean) =>
      loadEarlierUntil(() =>
        requestNativeChatMessageReveal(scrollRef.current, { messageId }, { probe: false, focus })
      ),
    [loadEarlierUntil, scrollRef]
  )
  const roomLinks = useMemo<BotGroupRoomLinks>(
    () => ({
      onLinkClick,
      request: surface.requestLinkActions,
      rootRef: surface.rootRef,
      openQuestion
    }),
    [onLinkClick, surface.requestLinkActions, surface.rootRef, openQuestion]
  )
  const stop = useCallback(
    (botId?: string) => {
      if (!group) {
        return
      }
      void callBotRpc<{ results: { ok: boolean; refusal?: { message: string } }[] }>(
        group,
        'bots.groups.stop',
        { groupId: group.id, botId, threadId }
      )
        .then(({ results }) => {
          for (const result of results) {
            if (!result.ok) {
              toast.error(
                result.refusal?.message ??
                  translate('bots.groups.stopCouldNotBeConfirmed', 'Stop could not be confirmed.')
              )
            }
          }
        })
        .catch((error: unknown) => toast.error(botErrorText(error)))
    },
    [group, threadId]
  )
  const stopAll = useCallback(() => stop(), [stop])
  const reply = useCallback(
    (botId: string) => {
      if (!group) {
        return
      }
      writeNativeChatDraftCache(
        roomScope,
        botGroupReplyDraft(botId, readNativeChatDraftCache(roomScope), group, localBots)
      )
      composerRef.current?.focus()
    },
    [roomScope, group, localBots]
  )

  const { jumpToLatest, scrollMessageToTop } = follow
  const sendJump = useBotGroupSendJumpGuard(messageRailRef, jumpToLatest)
  // This visit takes a notification click's request from the tab, so leaving the room ends it.
  const [asked, setAsked] = useNativeChatViewState<object | null>('bot-group-show-latest', null)
  const [latestAsked, setLatestAsked] = useState<object | null>(null)
  const isFront = isVisible && isFocusedGroup
  useEffect(() => {
    if (asked) {
      setAsked((current) => (current === asked ? null : current))
    }
    if (asked || !isFront) {
      setLatestAsked(isFront ? asked : null)
    }
  }, [asked, isFront, setAsked])
  const showLatest = useCallback(() => {
    jumpToLatest()
    setLatestAsked(null)
  }, [jumpToLatest])
  const onSent = useCallback(
    (message: BotGroupMessage) => {
      apply({ kind: 'sent', message })
      sendJump.onSent()
    },
    [apply, sendJump]
  )
  const { transport, post, pendingPost, retryPendingPost, discardPendingPost } =
    useBotGroupComposerTransport({
      roomId,
      threadId,
      group,
      bots: localBots,
      chosen,
      onSent,
      onError: setError,
      onSubmitted: sendJump.onSubmitted
    })
  const pendingRow = pendingPost && !ownerRows.has(pendingPost.id) ? pendingPost : null
  return (
    <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
      <NativeChatSurface surface={surface} working={working} data-bot-group={group?.id}>
        {group
          ? readers.map((turn) => (
              <BotGroupSessionReader
                key={turn.sessionId}
                target={botTarget(group)}
                turn={turn}
                chosen={turn.sessionId === chosenId}
                visible={isVisible}
                report={report}
              />
            ))
          : null}
        {group && roomName && !surface.find.isOpen && (messages.length > 0 || pendingRow) ? (
          <BotGroupChatHeader group={group} title={roomName} />
        ) : null}
        <NativeChatDockTranscript>
          <NativeChatMentionNamesContext.Provider value={mentionNames}>
            <NativeChatTranscriptViewport
              scrollRef={follow.scrollRef}
              scrollerProps={follow.scrollerProps}
              toolRunScroll={follow.toolRunScroll}
              forwardedGesture={follow.forwardedGesture}
              // While an older-history jump pages in, Jump to latest stays as its cancel control,
              // even when the transcript is still at the live end.
              showJump={follow.showJump || railJumpPending}
              onJump={() => {
                // Going back to the live discussion ends an older-history rail jump still paging.
                messageRailRef.current?.cancelJump()
                follow.jumpToLatest()
              }}
              deferToolRunMount
              memoryKey={`bot-group:${roomId}`}
              overlays={
                <>
                  <NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />
                  <BotGroupMessageRail
                    ref={messageRailRef}
                    roomId={roomId}
                    group={data?.group}
                    threadId={threadId}
                    messages={messages}
                    ownerRows={ownerRows}
                    loaded={loaded}
                    replies={data?.replies ?? EMPTY_REPLIES}
                    onPendingChange={setRailJumpPending}
                    hasEarlier={data?.hasEarlier === true}
                    loadEarlier={loadEarlier}
                    isVisible={isVisible}
                    scrollRef={follow.scrollRef}
                    listRef={messageListRef}
                  />
                </>
              }
            >
              <BotGroupTranscriptOwner
                context={roomContext}
                sessionId={null}
                tabId={tabId}
                isVisible={isVisible}
              >
                <NativeChatTranscriptColumn
                  ref={follow.contentRef}
                  className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}
                  botGroupRailClearance
                >
                  {data?.hasEarlier ? (
                    <Button variant="ghost" size="sm" onClick={loadEarlier}>
                      {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
                    </Button>
                  ) : null}
                  {!data ? (
                    <p className="text-sm text-chat-foreground-faint">
                      {t('bots.groups.loadingGroup', 'Loading group…')}
                    </p>
                  ) : messages.length === 0 && !pendingRow ? (
                    <BotGroupStart
                      room={room}
                      group={data.group}
                      bots={localBots}
                      scope={roomScope}
                      focus={() => composerRef.current?.focus()}
                    />
                  ) : (
                    <BotGroupMessageList
                      ref={messageListRef}
                      messages={messages}
                      hostId={data.group.hostId}
                      groupId={data.group.id}
                      threadId={threadId}
                      tabId={tabId}
                      isVisible={isVisible}
                      findActive={
                        surface.find.isOpen && nativeChatFindQuery(surface.find.query).length > 0
                      }
                      scrollRef={follow.scrollRef}
                      programmaticScrollMarks={follow.programmaticScrollMarks}
                      isFollowingEnd={follow.isFollowingEnd}
                      readerAtEnd={follow.readerAtEnd}
                      leaveEnd={follow.leaveEnd}
                      showLatest={isFront && latestAsked ? showLatest : null}
                      ownerRows={ownerRows}
                      roomContext={roomContext}
                      fileContexts={fileContexts}
                      roomLinks={roomLinks}
                      roomRows={rows}
                      sessions={sessions}
                      onStop={stop}
                      onReply={reply}
                      revealRef={revealRow}
                      scrollMessageToTop={scrollMessageToTop}
                      unaskedOwnerIds={unaskedOwnerIds}
                    />
                  )}
                  {data && pendingRow ? (
                    <MessageRow
                      message={botGroupPendingPostMessage(pendingRow)}
                      expandSignal={false}
                      structuredAttachments
                      runtimeContext={roomContext?.runtimeContext ?? null}
                      onScrollMessageToTop={scrollMessageToTop}
                      deliveryNotice={
                        nativeChatUploadDeliveryNotice({
                          uploadState: pendingRow.upload,
                          stalled: pendingRow.stalled,
                          onRetry: retryPendingPost,
                          onDismiss: discardPendingPost
                        }) ?? { sending: true }
                      }
                    />
                  ) : null}
                </NativeChatTranscriptColumn>
              </BotGroupTranscriptOwner>
            </NativeChatTranscriptViewport>
          </NativeChatMentionNamesContext.Provider>
        </NativeChatDockTranscript>
        <NativeChatDock active={isVisible}>
          {group ? (
            <BotGroupApprovalDock
              group={group}
              messages={loaded}
              sessions={sessions}
              bots={localBots}
              post={post}
              isPosting={pendingPost !== null}
              onError={setError}
            />
          ) : null}
          <GroupComposer
            ref={composerRef}
            terminalTabId={tabId}
            paneKey={roomScope}
            draftScopeKey={roomScope}
            targetPtyId={null}
            agent={
              chosen?.agent ??
              readers.find((reader) => reader.sessionId === chosenId)?.agent ??
              'claude'
            }
            structuredTransport={transport}
            room={room}
            isWorking={working}
            canSend={Boolean(group)}
            onStop={stopAll}
            notices={notices}
          />
        </NativeChatDock>
      </NativeChatSurface>
    </NativeChatPaneFileDropSurface>
  )
}
