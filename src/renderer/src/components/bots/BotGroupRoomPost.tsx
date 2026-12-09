import type { ComponentProps } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupRoomRow } from '../../../../shared/bots/bot-group-room-order'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow, type MessageRowProps } from '../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import { BotGroupTurn, MeasuredBotGroupTurn } from './BotGroupTurn'
import { MeasuredBotGroupTimeline, renderBotGroupTimeline } from './BotGroupTimeline'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotGroupTurnRowsOwner, type BotGroupTurnRowsOwner } from './use-bot-group-turn-rows'
import type { BotGroupRoomViewport } from './use-bot-transcript-follow'

import {
  blocksBotGroupWindow,
  canWindowBotGroupTimeline,
  isBotGroupWindowHarnessScope,
  type BotGroupTimelineViewState
} from './bot-group-window-eligibility'

export function botGroupWindowHarnessEnabled(
  group: Pick<BotGroup, 'hostId' | 'remoteMembers'> | undefined,
  threadId: string | undefined
) {
  if (!import.meta.env.DEV || import.meta.env.VITE_ORCA_BOT_GROUP_WINDOW_HARNESS !== '1') {
    return false
  }
  return isBotGroupWindowHarnessScope({
    optedIn: true,
    webClient: isWebClientLocation(),
    hostId: group?.hostId,
    threaded: threadId !== undefined,
    hasRemoteMembers: Boolean(group?.remoteMembers?.length)
  })
}

type TurnProps = ComponentProps<typeof BotGroupTurn>
type RoomPostContext = {
  group: Pick<BotGroup, 'id' | 'hostId' | 'members'>
  threadId?: string
  tabId: string
  isVisible: boolean
  sessions: ReadonlyMap<string, BotGroupSession>
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  fileContexts: ReadonlyMap<string, NonNullable<TurnProps['files']>>
  runtimeContext: MessageRowProps['runtimeContext']
  roomLinks: TurnProps['roomLinks']
  rows: BotGroupTranscriptRows
  stop: TurnProps['onStop']
  reply: TurnProps['onReply']
}

type MeasuredRoom = {
  scopeKey: string
  viewport: BotGroupRoomViewport
  view: Omit<BotGroupTimelineViewState, 'visible' | 'blockedSession'>
}

type RoomTimelineProps = {
  posts: readonly BotGroupRoomRow[]
  room: RoomPostContext
  scrollMessageToTop: TurnProps['scrollMessageToTop']
}

function renderRoomPost(
  message: BotGroupRoomRow,
  room: RoomPostContext,
  scrollMessageToTop: TurnProps['scrollMessageToTop'],
  turnRowsOwner?: BotGroupTurnRowsOwner
): React.JSX.Element {
  const ownerMessage = room.ownerRows.get(message.id)
  return (
    <>
      {message.detached ? null : ownerMessage ? (
        <MessageRow
          message={ownerMessage}
          expandSignal={false}
          structuredAttachments
          runtimeContext={room.runtimeContext}
          onScrollMessageToTop={scrollMessageToTop}
        />
      ) : message.fromItems && message.turns.length === 1 ? null : (
        <BotGroupPeerRequestLine message={message} />
      )}
      {message.turns.map((turn) => {
        const props = {
          hostId: room.group.hostId,
          groupId: room.group.id,
          threadId: room.threadId,
          turn,
          line: message.fromItems && message.turns.length === 1 ? message : undefined,
          detached: message.detached,
          tabId: room.tabId,
          isVisible: room.isVisible,
          files: room.fileContexts.get(turn.botId) ?? null,
          roomLinks: room.roomLinks,
          roomRows: room.rows,
          session: room.sessions.get(turn.sessionId),
          onStop: room.stop,
          onReply: room.reply,
          scrollMessageToTop
        }
        return turnRowsOwner ? (
          <MeasuredBotGroupTurn
            key={turn.operationId}
            {...props}
            transcriptPostId={message.id}
            turnRowsOwner={turnRowsOwner}
          />
        ) : (
          <BotGroupTurn key={turn.operationId} {...props} />
        )
      })}
      {message.remoteAsks?.map((ask) => (
        <BotGroupRemoteAsk key={ask.requestId} ask={ask} />
      ))}
    </>
  )
}

export function BotGroupRoomTimeline({
  posts,
  room,
  scrollMessageToTop,
  windowing
}: RoomTimelineProps & { windowing?: MeasuredRoom }) {
  if (!windowing) {
    return renderBotGroupTimeline(posts, (post) => renderRoomPost(post, room, scrollMessageToTop))
  }
  return (
    <MeasuredRoomTimeline
      key={windowing.scopeKey}
      posts={posts}
      room={room}
      scrollMessageToTop={scrollMessageToTop}
      windowing={windowing}
    />
  )
}

function MeasuredRoomTimeline({
  posts,
  room,
  scrollMessageToTop,
  windowing
}: RoomTimelineProps & { windowing: MeasuredRoom }) {
  const turnRowsOwner = useBotGroupTurnRowsOwner(windowing.scopeKey, posts)
  const blockedSession = room.group.members.some(({ sessionId }) =>
    blocksBotGroupWindow(room.sessions.get(sessionId))
  )
  const complete = !canWindowBotGroupTimeline(
    {
      ...windowing.view,
      visible: room.isVisible,
      blockedSession
    },
    posts
  )
  return (
    <MeasuredBotGroupTimeline
      posts={posts}
      renderPost={(post) => renderRoomPost(post, room, scrollMessageToTop, turnRowsOwner)}
      viewport={windowing.viewport}
      active={room.isVisible && windowing.view.focusedGroup}
      complete={complete}
      turnRowsOwner={turnRowsOwner}
    />
  )
}
