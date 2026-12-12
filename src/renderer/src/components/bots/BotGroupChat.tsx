import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botGroupReplyDraft } from '../../../../shared/bots/bot-group-mentions'
import { BotGroupTranscriptOwner, useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  type BotGroupMessage,
  type BotGroupTurn as Turn
} from '../../../../shared/bots/bot-group'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import { NativeChatPaneFileDropSurface } from '../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { useBotGroupComposerRoom } from './use-bot-group-composer-room'
import {
  botGroupPendingPostMessage,
  useBotGroupComposerTransport
} from './use-bot-group-composer-transport'
import { useBotTranscriptFollow } from './use-bot-transcript-follow'
import { NativeChatMentionNamesContext } from '../native-chat/native-chat-markdown-mentions'
import { botGroupRoomTimeline } from '../../../../shared/bots/bot-group-room-order'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupUnaskedLine, unaskedOwnerPostIds } from './BotGroupUnaskedLine'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptViewport } from '../native-chat/NativeChatTranscriptViewport'
import { NativeChatDock, NativeChatDockTranscript } from '../native-chat/pane/dock/NativeChatDock'
import { useNativeChatSurface } from '../native-chat/use-native-chat-surface'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupSessionReader, useBotGroupSessions } from './BotGroupSessionReader'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '../native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { nativeChatUploadDeliveryNotice } from '../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'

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

  const [error, setError] = useState<string | null>(null)
  const { sessions, report } = useBotGroupSessions()
  const { data, apply, loadEarlier } = useBotGroupTranscript(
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
    () => botGroupRoomTimeline(loaded, data?.replies),
    [loaded, data?.replies]
  )
  const unaskedOwnerIds = useMemo(() => unaskedOwnerPostIds(loaded), [loaded])
  const readers = useMemo(() => {
    if (!group) {
      return []
    }
    const bySession = new Map<
      string,
      Pick<Turn, 'sessionId' | 'agent'> & { operationIds: string[] }
    >()
    for (const member of group.members) {
      const bot = bots.find((bot) => bot.id === member.botId && bot.hostId === group.hostId)
      if (bot) {
        bySession.set(member.sessionId, {
          sessionId: member.sessionId,
          agent: bot.agent,
          operationIds: []
        })
      }
    }
    for (const message of messages) {
      for (const turn of message.turns) {
        if (!turn.revoked && !turn.frozenItems && turn.error === undefined) {
          const operationIds = bySession.get(turn.sessionId)?.operationIds ?? []
          operationIds.push(turn.operationId)
          bySession.set(turn.sessionId, {
            sessionId: turn.sessionId,
            agent: turn.agent,
            operationIds
          })
        }
      }
    }
    return [...bySession.values()]
  }, [group, bots, messages])
  const roomScope = `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`
  const { room, mentionNames, recipientId } = useBotGroupComposerRoom(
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
    messageCopyText: rows.messageCopyText,
    itemCount: messages.reduce(
      (count, message) =>
        count +
        1 +
        message.turns.length +
        (message.remoteAsks?.filter((ask) => ask.reply).length ?? 0),
      0
    ),
    isWorking: working,
    isVisible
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
        .catch((error: unknown) => toast.error(String(error)))
    },
    [group, threadId]
  )
  const reply = useCallback(
    (botId: string) => {
      if (!group) {
        return
      }
      writeNativeChatDraftCache(
        roomScope,
        botGroupReplyDraft(botId, readNativeChatDraftCache(roomScope), group, bots)
      )
      composerRef.current?.focus()
    },
    [roomScope, group, bots]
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
        <NativeChatDockTranscript>
          <NativeChatMentionNamesContext.Provider value={mentionNames}>
            <NativeChatTranscriptViewport
              scrollRef={follow.scrollRef}
              scrollerProps={follow.scrollerProps}
              toolRunScroll={follow.toolRunScroll}
              forwardedGesture={follow.forwardedGesture}
              showJump={follow.showJump}
              onJump={follow.jumpToLatest}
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
                    <div className="py-12 text-center">
                      <h2 className="text-sm font-medium text-chat-foreground">{group?.name}</h2>
                      <p className="mt-2 text-sm text-chat-foreground-faint">
                        {t(
                          'bots.groups.startAConversationWithThisGroupMentionBots',
                          'Start a conversation with this group. Mention bots with @Name or @everyone.'
                        )}
                      </p>
                    </div>
                  ) : (
                    messages.map((message) => (
                      <div key={message.id} className="space-y-5 empty:hidden">
                        {message.detached ? null : ownerRows.has(message.id) ? (
                          <MessageRow
                            message={ownerRows.get(message.id)!}
                            expandSignal={false}
                            structuredAttachments
                            runtimeContext={roomContext?.runtimeContext ?? null}
                            onScrollMessageToTop={scrollMessageToTop}
                          />
                        ) : message.fromItems && message.turns.length === 1 ? null : (
                          <BotGroupPeerRequestLine message={message} />
                        )}
                        {message.turns.map((turn) => (
                          <BotGroupTurn
                            key={turn.operationId}
                            hostId={data.group.hostId}
                            groupId={data.group.id}
                            threadId={threadId}
                            turn={turn}
                            line={
                              message.fromItems && message.turns.length === 1 ? message : undefined
                            }
                            detached={message.detached}
                            tabId={tabId}
                            isVisible={isVisible}
                            files={fileContexts.get(turn.botId) ?? null}
                            roomLinks={roomLinks}
                            roomRows={rows}
                            session={sessions.get(turn.sessionId)}
                            onStop={stop}
                            onReply={reply}
                            scrollMessageToTop={follow.scrollMessageToTop}
                          />
                        ))}
                        {message.remoteAsks?.map((ask) => (
                          <BotGroupRemoteAsk key={ask.requestId} ask={ask} />
                        ))}
                        {message.author.kind === 'owner' &&
                        !message.detached &&
                        unaskedOwnerIds.has(message.id) ? (
                          <BotGroupUnaskedLine />
                        ) : null}
                      </div>
                    ))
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
          <NativeChatComposer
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
            onStop={() => stop()}
            notices={error ? [{ key: 'bot-group-error', kind: 'error', text: error }] : []}
          />
        </NativeChatDock>
      </NativeChatSurface>
    </NativeChatPaneFileDropSurface>
  )
}
