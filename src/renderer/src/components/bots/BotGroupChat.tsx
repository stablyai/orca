import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botGroupReplyDraft } from '../../../../shared/bots/bot-group-mentions'
import { BotGroupTranscriptOwner, useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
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
import { BotGroupChatHeader, BotGroupEarlierMessages } from './BotGroupChatHeader'
import { NativeChatDock, NativeChatDockTranscript } from '../native-chat/pane/dock/NativeChatDock'
import { useNativeChatSurface } from '../native-chat/use-native-chat-surface'
import { NativeChatSurface } from '../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupSessionReader, useBotGroupSessions } from './BotGroupSessionReader'
import { useBotGroupReaders } from './use-bot-group-readers'
import { BotGroupMessageList } from './BotGroupMessageList'
import { botErrorText } from './bot-presentation'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { nativeChatFindQuery } from '../native-chat/viewport/find/native-chat-find-query'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupRoomStatus } from './BotGroupRoomStatus'
import { BotGroupDraftRecovery } from './BotGroupDraftRecovery'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botGroupDraftScopeKey } from '../native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { nativeChatUploadDeliveryNotice } from '../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'

const GroupComposer = memo(NativeChatComposer)
const EMPTY_MESSAGES: BotGroupMessage[] = []

export function BotGroupChat({
  hostId,
  roomId,
  tabId,
  isVisible,
  isFocusedGroup
}: {
  /** The room tab's entity: the group's id, or one of its threads'. */
  roomId: string
  hostId?: ExecutionHostId | null
  tabId: string
  isVisible: boolean
  isFocusedGroup: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const groups = useBotGroups(hostId !== null)
  const place = findBotGroupRoom(groups, roomId, hostId)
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
      appStoreActions.setTabLabel(tabId, roomName)
    }
  }, [tabId, roomName])
  const allBots = useBots()
  const owner = hostId ?? placeGroup?.hostId
  const bots = useMemo(() => allBots.filter((bot) => bot.hostId === owner), [allBots, owner])

  const { notices, setError } = useBotGroupRoomNotices(placeGroup)
  const { sessions, report } = useBotGroupSessions()
  const { data, apply, loadEarlier, readError, retryRead } = useBotGroupTranscript(
    place?.group,
    threadId,
    isVisible,
    setError
  )
  const group = data?.group ?? found
  const fileContexts = useBotGroupFileContexts(bots, group, tabId)
  const roomContext = (group && fileContexts.get(group.id)) ?? null
  useBotGroupRoomRead(data?.group, isVisible)
  const loaded = data?.messages ?? EMPTY_MESSAGES
  const messages = useMemo(
    () => botGroupRoomTimeline(loaded, data?.replies),
    [loaded, data?.replies]
  )
  const readers = useBotGroupReaders(group, bots, messages)
  const roomScope = botGroupDraftScopeKey(roomId, owner)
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
      readBlockedReason: data
        ? undefined
        : (readError ?? t('bots.groups.loadingGroup', 'Loading group…')),
      threadId,
      group,
      bots: localBots,
      chosen,
      onSent,
      onError: setError,
      onSubmitted: jumpToLatest
    })
  if (!place && hostId !== undefined) {
    return <BotGroupRoomStatus hostId={hostId} isVisible={isVisible} />
  }
  const pendingRow = pendingPost && !ownerRows.has(pendingPost.id) ? pendingPost : null
  return (
    <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
      <NativeChatSurface
        surface={surface}
        working={working}
        data-bot-group={group?.id}
        className={cn(
          '[--orca-pane-title-height:0px]',
          '[@container(height<15rem)]:[&_[data-composer-field]>.native-chat-composer-gutter]:py-1',
          '[@container(height<15rem)]:[&_[data-composer-field]_.native-chat-composer-card]:py-0.5'
        )}
      >
        <BotGroupChatHeader title={roomName} surface={surface} isVisible={isVisible} />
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
        <NativeChatDockTranscript>
          <NativeChatMentionNamesContext.Provider value={mentionNames}>
            <NativeChatTranscriptViewport
              scrollRef={follow.scrollRef}
              scrollerProps={follow.scrollerProps}
              toolRunScroll={follow.toolRunScroll}
              forwardedGesture={follow.forwardedGesture}
              showJump={follow.showJump}
              onJump={follow.jumpToLatest}
              memoryKey={roomScope}
            >
              {data?.hasEarlier ? <BotGroupEarlierMessages load={loadEarlier} /> : null}
              <BotGroupTranscriptOwner
                context={roomContext}
                sessionId={null}
                tabId={tabId}
                isVisible={isVisible}
              >
                <NativeChatTranscriptColumn
                  ref={follow.contentRef}
                  className={cn(
                    BOT_GROUP_TRANSCRIPT_COLUMN_CLASS,
                    '[[data-native-chat-dock-fit~=transcript]_&]:pb-1',
                    data?.hasEarlier ? 'pt-10' : 'pt-3'
                  )}
                >
                  {!data && readError ? (
                    <div className="flex flex-col items-center gap-3 py-4 text-center">
                      <p
                        role="alert"
                        className="text-sm text-chat-warning [overflow-wrap:anywhere]"
                      >
                        {readError}
                      </p>
                      <Button size="sm" variant="outline" onClick={retryRead}>
                        {t('bots.groups.retryOpen', 'Retry')}
                      </Button>
                    </div>
                  ) : !data ? (
                    <p role="status" className="text-sm text-chat-foreground-faint">
                      {t('bots.groups.loadingGroup', 'Loading group…')}
                    </p>
                  ) : messages.length === 0 && !pendingRow ? (
                    <p className="py-12 text-center text-sm text-chat-foreground-faint">
                      {t(
                        'bots.groups.startAConversationWithThisGroupMentionBots',
                        'Start a conversation with this group. Mention bots with @Name or @everyone.'
                      )}
                    </p>
                  ) : (
                    <BotGroupMessageList
                      messages={messages}
                      hasEarlier={data.hasEarlier}
                      draftScope={roomScope}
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
                      leaveEnd={follow.leaveEnd}
                      ownerRows={ownerRows}
                      roomContext={roomContext}
                      fileContexts={fileContexts}
                      roomLinks={roomLinks}
                      roomRows={rows}
                      sessions={sessions}
                      onStop={stop}
                      replyBots={localBots}
                      onReply={reply}
                      scrollMessageToTop={scrollMessageToTop}
                    />
                  )}
                  {pendingRow ? (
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
          {data ? (
            <BotGroupDraftRecovery group={data.group} roomId={roomId} title={roomName} />
          ) : null}
          <GroupComposer
            ref={composerRef}
            terminalTabId={tabId}
            paneKey={roomScope}
            draftScopeKey={roomScope}
            targetPtyId={null}
            agent={readers.find((reader) => reader.sessionId === chosenId)?.agent ?? 'claude'}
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
