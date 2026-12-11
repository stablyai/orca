import { botTarget, callBotRpc } from '@/lib/bot-hosts'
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
  buildBotGroupThreadForest,
  DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
  findBotGroupRoom,
  type BotGroupMessage,
  type BotGroupTurn as Turn
} from '../../../../shared/bots/bot-group'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import { NativeChatPaneFileDropSurface } from '../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { useBotGroupComposerRoom } from './use-bot-group-composer-room'
import { useBotGroupComposerTransport } from './use-bot-group-composer-transport'
import { useBotTranscriptFollow } from './use-bot-transcript-follow'
import { NativeChatMentionNamesContext } from '../native-chat/native-chat-markdown-mentions'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptViewport } from '../native-chat/NativeChatTranscriptViewport'
import { NativeChatDock, NativeChatDockTranscript } from '../native-chat/pane/dock/NativeChatDock'
import { useNativeChatSurface } from '../native-chat/use-native-chat-surface'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../native-chat/NativeChatSurface'
import { useBotGroupLinkContextFor, type BotGroupRoomLinks } from './use-bot-group-room-links'
import { BotGroupSessionReader, type BotGroupSession } from './BotGroupSessionReader'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { BotGroupReplyBanner } from './BotGroupReplyBanner'
import { BotGroupNewReplyPill } from './BotGroupNewReplyPill'
import { useBotGroupThreadNavigation } from './use-bot-group-thread-navigation'
import { useBotGroupReplyTarget } from './use-bot-group-reply-target'
import { useBotGroupTurnWorkers } from './use-bot-group-turn-workers'
import { BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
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
  const [sessions, setSessions] = useState<ReadonlyMap<string, BotGroupSession>>(() => new Map())
  const report = useCallback(
    (sessionId: string, session: BotGroupSession | null) =>
      setSessions((current) => {
        if (session ? current.get(sessionId) === session : !current.has(sessionId)) {
          return current
        }
        const next = new Map(current)
        if (session) {
          next.set(sessionId, session)
        } else {
          next.delete(sessionId)
        }
        return next
      }),
    []
  )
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
  const workersByDispatchId = useBotGroupTurnWorkers(group, loaded, data?.replies, isVisible)
  const forest = useMemo(
    () =>
      buildBotGroupThreadForest(loaded, data?.replies, {
        maxVisualDepth: DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH
      }),
    [loaded, data?.replies]
  )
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
    const trackTurn = (turn: Turn): void => {
      if (turn.revoked || turn.frozenItems || turn.error !== undefined) {
        return
      }
      const existing = bySession.get(turn.sessionId)
      if (existing) {
        if (!existing.operationIds.includes(turn.operationId)) {
          existing.operationIds.push(turn.operationId)
        }
      } else {
        bySession.set(turn.sessionId, {
          sessionId: turn.sessionId,
          agent: turn.agent,
          operationIds: [turn.operationId]
        })
      }
    }
    for (const message of loaded) {
      for (const turn of message.turns) {
        trackTurn(turn)
      }
    }
    for (const posted of data?.replies ?? []) {
      trackTurn(posted.turn)
    }
    return [...bySession.values()]
  }, [group, bots, loaded, data?.replies])
  const { room, mentionNames, recipientId } = useBotGroupComposerRoom(
    `bot-group:${roomId}`,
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
        loaded.flatMap((message): [string, NativeChatMessage][] =>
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
    [loaded]
  )
  const ownerRowList = useMemo(() => [...ownerRows.values()], [ownerRows])
  useBotGroupTranscriptRows(rows, 'room', ownerRowList)
  const follow = useBotTranscriptFollow({
    messageCopyText: rows.messageCopyText,
    itemCount:
      forest.reduce((count, root) => count + 1 + root.descendantCount, 0) +
      loaded.reduce(
        (count, message) => count + (message.remoteAsks?.filter((ask) => ask.reply).length ?? 0),
        0
      ),
    isWorking: working,
    isVisible
  })
  const threadNav = useBotGroupThreadNavigation({
    roomId,
    forest,
    scrollRef: follow.scrollRef
  })
  const roomLinkContext = roomContext?.fileLinkContext ?? null
  const linkContextFor = useBotGroupLinkContextFor(fileContexts, roomLinkContext)
  const surface = useNativeChatSurface({
    tabId,
    sessionId: `bot-group:${roomId}`,
    isVisible,
    isFocusedGroup,
    composerRef,
    transcriptRef: follow.transcriptRef,
    fileLinkContext: roomLinkContext,
    composerReady: Boolean(group),
    conversationShown: forest.length > 0,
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
  const { replyTarget, displayPlacement, replyToMessage, replyToBot, clearReplyTarget } =
    useBotGroupReplyTarget({ roomId, group, bots, composerRef })

  const { jumpToLatest } = follow
  const { jumpToNode } = threadNav
  const onSent = useCallback(
    (message: BotGroupMessage) => {
      clearReplyTarget()
      apply({ kind: 'sent', message })
      if (message.displayPlacement?.kind === 'attach') {
        jumpToNode(message.id)
      } else {
        jumpToLatest()
      }
    },
    [apply, clearReplyTarget, jumpToLatest, jumpToNode]
  )
  const transport = useBotGroupComposerTransport({
    roomId,
    threadId,
    group,
    chosen,
    displayPlacement,
    onSent,
    onError: setError
  })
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
              overlays={
                <>
                  <NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />
                  <BotGroupNewReplyPill
                    notice={threadNav.newReplyNotice}
                    onView={threadNav.viewNewReply}
                    onDismiss={threadNav.dismissNewReply}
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
                  ) : forest.length === 0 ? (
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
                    <BotGroupThreadTree
                      forest={forest}
                      hostId={data.group.hostId}
                      groupId={data.group.id}
                      threadId={threadId}
                      tabId={tabId}
                      isVisible={isVisible}
                      sessions={sessions}
                      workersByDispatchId={workersByDispatchId}
                      fileContexts={fileContexts}
                      roomContext={roomContext}
                      roomLinks={roomLinks}
                      roomRows={rows}
                      ownerRows={ownerRows}
                      collapsedIds={threadNav.collapsedIds}
                      onToggleCollapse={threadNav.toggleCollapse}
                      onExpandBranch={threadNav.expandBranch}
                      highlightedNodeId={threadNav.highlightedNodeId}
                      onStop={stop}
                      onReplyToMessage={replyToMessage}
                      onReplyToBot={replyToBot}
                      onLoadEarlier={data.hasEarlier ? loadEarlier : undefined}
                      scrollMessageToTop={follow.scrollMessageToTop}
                    />
                  )}
                </NativeChatTranscriptColumn>
              </BotGroupTranscriptOwner>
            </NativeChatTranscriptViewport>
          </NativeChatMentionNamesContext.Provider>
        </NativeChatDockTranscript>
        <NativeChatDock active={isVisible}>
          {group ? <BotGroupApprovalDock group={group} sessions={sessions} /> : null}
          <BotGroupReplyBanner target={replyTarget} onCancel={clearReplyTarget} />
          <NativeChatComposer
            ref={composerRef}
            terminalTabId={tabId}
            paneKey={`bot-group:${roomId}`}
            draftScopeKey={`bot-group:${roomId}`}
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
