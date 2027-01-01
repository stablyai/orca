import { BotGroupStart } from './BotGroupChatStart'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botGroupReplyDraft } from '../../../../../shared/bots/groups/bot-group-mentions'
import { BotGroupTranscriptOwner, useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
  type BotGroup,
  type BotGroupMessage
} from '../../../../../shared/bots/groups/bot-group'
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
import { useBotGroupMembers } from './use-bot-group-members'
import { BotGroupChatHeader } from './BotGroupChatHeader'
import { botGroupMemberBots, withCurrentBotGroupLooks } from '#shared/bots/groups/bot-group-roster'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupSessionReader, useBotGroupSessions } from './BotGroupSessionReader'
import { useBotGroupReaders } from './use-bot-group-readers'
import { BotGroupMessageList } from './BotGroupMessageList'
import { botErrorText } from '../core/bot-presentation'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { nativeChatFindQuery } from '../../native-chat/viewport/find/native-chat-find-query'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BotGroupManagementTab } from './BotGroupManagementTab'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { nativeChatUploadDeliveryNotice } from '../../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

const GroupComposer = memo(NativeChatComposer)
const EMPTY_MESSAGES: BotGroupMessage[] = []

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
  const managementGroup = placeGroup ?? group
  const [groupView, setGroupView] = useState<'home' | 'management'>('home')
  useEffect(() => {
    setGroupView('home')
  }, [roomId])
  const members = useBotGroupMembers(group ?? null)
  const headerMembers = useMemo(() => (group ? botGroupMemberBots(group, bots) : []), [group, bots])
  const fileContexts = useBotGroupFileContexts(bots, group, tabId)
  const roomContext = (group && fileContexts.get(group.id)) ?? null
  useBotGroupRoomRead(group?.folderWorkspaceId, isVisible)
  const loaded = data?.messages ?? EMPTY_MESSAGES
  const timeline = useMemo(
    () => botGroupRoomTimeline(loaded, data?.replies, data?.hasEarlier),
    [loaded, data?.replies, data?.hasEarlier]
  )
  const messages = useMemo(
    () => withCurrentBotGroupLooks(timeline, group?.hostId, bots),
    [timeline, group?.hostId, bots]
  )
  const unaskedOwnerIds = useMemo(() => unaskedOwnerPostIds(loaded), [loaded])
  const readers = useBotGroupReaders(group, bots, messages)
  const roomScope = `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`
  const { room, composerGroup, mentionNames, recipientId, localBots } = useBotGroupComposerRoom(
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
  const recallSource = useMemo(() => {
    // An automation's post is served as its owner's, but its words were never typed here.
    const typed = messages.filter((message) => message.memorySource === undefined)
    return {
      messages: typed.flatMap(({ id }) => ownerRows.get(id) ?? []),
      groupPosts: true,
      withoutImageMarkers: true
    }
  }, [messages, ownerRows])
  useBotGroupTranscriptRows(rows, 'room', ownerRowList)
  const revealRow = useRef<((messageId: string) => boolean) | null>(null)
  const cancelRestore = useRef<(() => void) | null>(null)
  const onReaderScroll = useCallback(() => {
    stopLoading()
    cancelRestore.current?.()
  }, [stopLoading])
  const follow = useBotTranscriptFollow({
    rows,
    revealRow,
    cancelRestoreRef: cancelRestore,
    onReaderScroll,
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
      void callBotRpc(group, 'bots.groups.stop', { groupId: group.id, botId, threadId })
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

  const { jumpToLatest: followJumpToLatest, scrollMessageToTop } = follow
  const jumpToLatest = useCallback(() => {
    // Cancel any pending clamped restore so later visual growth does not undo the jump to end.
    cancelRestore.current?.()
    followJumpToLatest()
  }, [followJumpToLatest])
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
      jumpToLatest()
    },
    [apply, jumpToLatest]
  )
  const { transport, post, pendingPost, retryPendingPost, discardPendingPost } =
    useBotGroupComposerTransport({
      roomId,
      threadId,
      group: composerGroup,
      bots: localBots,
      chosen,
      onSent,
      onError: setError,
      onSubmitted: jumpToLatest
    })
  const pendingRow = pendingPost && !ownerRows.has(pendingPost.id) ? pendingPost : null
  const onManagementGroupChanged = useCallback(
    (next: BotGroup) => apply({ kind: 'group', group: botGroupRoom(next, threadId) }),
    [apply, threadId]
  )
  const managementVisible = groupView === 'management' && !threadId && managementGroup !== undefined
  return (
    <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
      <NativeChatSurface
        surface={surface}
        working={working}
        data-bot-group={group?.id}
        className="relative"
      >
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
        {group && !threadId && roomName ? (
          <Tabs
            value={groupView}
            onValueChange={(value) => setGroupView(value as 'home' | 'management')}
            className="flex-none gap-0"
            aria-label="Group views"
          >
            <TabsList variant="line" size="header" className="h-9 border-b border-border px-2">
              <TabsTrigger value="home">Home</TabsTrigger>
              <TabsTrigger value="management">Management</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
        {managementVisible ? (
          <div className="absolute inset-x-0 bottom-0 top-9 z-10 flex min-h-0 flex-col bg-background">
            <BotGroupManagementTab
              group={managementGroup}
              onGroupChanged={onManagementGroupChanged}
            />
          </div>
        ) : null}
        {group && roomName && !surface.find.isOpen && (messages.length > 0 || pendingRow) ? (
          <BotGroupChatHeader members={headerMembers} title={roomName} />
        ) : null}
        <NativeChatDockTranscript>
          <NativeChatMentionNamesContext.Provider value={mentionNames}>
            <NativeChatTranscriptViewport
              scrollRef={follow.scrollRef}
              scrollerProps={follow.scrollerProps}
              toolRunScroll={follow.toolRunScroll}
              forwardedGesture={follow.forwardedGesture}
              showJump={follow.showJump}
              onJump={jumpToLatest}
              deferToolRunMount
              memoryKey={`bot-group:${roomId}`}
              overlays={<NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />}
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
                      messages={messages}
                      members={members}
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
                      repinIfFollowing={follow.repinIfFollowing}
                      recordApplicationGeometry={follow.recordApplicationGeometry}
                      ownerRows={ownerRows}
                      roomContext={roomContext}
                      fileContexts={fileContexts}
                      roomLinks={roomLinks}
                      roomRows={rows}
                      sessions={sessions}
                      onStop={stop}
                      onReply={reply}
                      revealRef={revealRow}
                      cancelRestoreRef={cancelRestore}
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
        <NativeChatDock active={isVisible && !managementVisible}>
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
            recallSource={recallSource}
            onStop={stopAll}
            notices={notices}
          />
        </NativeChatDock>
      </NativeChatSurface>
    </NativeChatPaneFileDropSurface>
  )
}
