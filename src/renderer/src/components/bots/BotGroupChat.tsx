import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { readBotRoomMember, useBotMessageCount } from './bot-message-counts'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { BotGroupStart } from './BotGroupChatStart'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botGroupReplyDraft } from '../../../../shared/bots/bot-group-mentions'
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
} from '../../../../shared/bots/bot-group'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import { NativeChatPaneFileDropSurface } from '../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { useBotGroupComposerRoom, useBotGroupRoomNotices } from './use-bot-group-composer-room'
import { botGroupPendingPostMessage } from './bot-group-pending-post'
import { useBotGroupComposerTransport } from './use-bot-group-composer-transport'
import { useBotTranscriptFollow } from './use-bot-transcript-follow'
import { NativeChatMentionNamesContext } from '../native-chat/native-chat-markdown-mentions'
import { botGroupRoomTimeline } from '../../../../shared/bots/bot-group-room-order'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptViewport } from '../native-chat/NativeChatTranscriptViewport'
import { NativeChatDock, NativeChatDockTranscript } from '../native-chat/pane/dock/NativeChatDock'
import { useNativeChatSurface } from '../native-chat/use-native-chat-surface'
import { BotGroupChatHeader } from './BotGroupChatHeader'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupSessionReader, useBotGroupSessions } from './BotGroupSessionReader'
import { useBotGroupReaders } from './use-bot-group-readers'
import { BotGroupMessageList } from './BotGroupMessageList'
import { botErrorText } from './bot-presentation'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { nativeChatFindQuery } from '../native-chat/viewport/find/native-chat-find-query'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '../native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { nativeChatUploadDeliveryNotice } from '../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'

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
  const { data, apply, loadEarlier, readCurrent } = useBotGroupTranscript(
    place?.group,
    threadId,
    isVisible,
    setError
  )
  const group = data?.group ?? found
  const fileContexts = useBotGroupFileContexts(bots, group, tabId)
  const roomContext = (group && fileContexts.get(group.id)) ?? null
  useBotGroupRoomRead(group?.folderWorkspaceId, isVisible)
  const rowKey = placeGroup ? botSidebarEntryKey(placeGroup) : ''
  const unreadMessages = useBotMessageCount(rowKey, roomId)
  const loaded = data?.messages ?? EMPTY_MESSAGES
  const messages = useMemo(
    () => botGroupRoomTimeline(loaded, data?.replies),
    [loaded, data?.replies]
  )
  const readers = useBotGroupReaders(group, bots, messages)
  const canRead = isVisible && isFocusedGroup && readCurrent
  useEffect(() => {
    if (!canRead || !unreadMessages || !placeGroup) {
      return
    }
    const mark = () => {
      if (!isOrcaWindowForegroundFocused()) {
        return
      }
      for (const { sessionId, operationIds } of readers) {
        const session = sessions.get(sessionId)
        if (!session?.readCurrent || session.status !== 'ready' || !session.journalCursor) {
          continue
        }
        const shown = new Set<string>()
        for (const operation of operationIds) {
          const items = session.groupTurnItems(operation)
          const turn = items.find((item) => item.body.kind === 'turn')?.body
          if (
            turn?.kind === 'turn' &&
            turn.state === 'completed' &&
            items.some((item) => item.body.kind === 'message' && item.body.role === 'assistant')
          ) {
            shown.add(turn.turnId)
          }
        }
        readBotRoomMember(placeGroup.hostId, sessionId, roomId, session.journalCursor, shown)
      }
    }
    mark()
    window.addEventListener('focus', mark)
    return () => window.removeEventListener('focus', mark)
  }, [canRead, roomId, unreadMessages, placeGroup, readers, sessions])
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
  const follow = useBotTranscriptFollow({
    rows,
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
  const roomLinks = useMemo<BotGroupRoomLinks>(
    () => ({ onLinkClick, request: surface.requestLinkActions, rootRef: surface.rootRef }),
    [onLinkClick, surface.requestLinkActions, surface.rootRef]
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
  const onSent = useCallback(
    (message: BotGroupMessage) => {
      apply({ kind: 'sent', message })
      jumpToLatest()
    },
    [apply, jumpToLatest]
  )
  const { transport, pendingPost, retryPendingPost, discardPendingPost } =
    useBotGroupComposerTransport({
      roomId,
      threadId,
      group,
      bots: localBots,
      chosen,
      onSent,
      onError: setError,
      onSubmitted: jumpToLatest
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
              showJump={follow.showJump}
              onJump={follow.jumpToLatest}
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
                      readerAtEnd={follow.readerAtEnd}
                      leaveEnd={follow.leaveEnd}
                      ownerRows={ownerRows}
                      roomContext={roomContext}
                      fileContexts={fileContexts}
                      roomLinks={roomLinks}
                      roomRows={rows}
                      sessions={sessions}
                      onStop={stop}
                      onReply={reply}
                      scrollMessageToTop={scrollMessageToTop}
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
          {group ? <BotGroupApprovalDock group={group} sessions={sessions} /> : null}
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
