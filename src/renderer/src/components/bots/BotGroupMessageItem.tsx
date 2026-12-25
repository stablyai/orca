import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupUnaskedLine } from './BotGroupUnaskedLine'
import { WorkspaceResume } from './WorkspaceResume'
import { WorkspaceTurnStatus } from './WorkspaceTurnStatus'

type TimelineMessage = BotGroupMessage & { detached?: true }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

export type BotGroupMessageItemProps = {
  message: TimelineMessage
  isLast: boolean
  hostId: BotGroup['hostId']
  groupId: string
  threadId: string | undefined
  tabId: string
  isVisible: boolean
  ownerRow: NativeChatMessage | undefined
  roomContext: BotGroupFileContext | null
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  sessions: ReadonlyMap<string, BotGroupSession>
  onStop: (botId?: string) => void
  onReply: (botId: string) => void
  onLocateOriginal: (targetMessageId: string) => Promise<boolean> | boolean | void
  scrollMessageToTop: (row: HTMLElement, edge?: 'start' | 'end', inset?: number) => void
  isUnasked: boolean
}

export function BotGroupMessageItem({
  message,
  isLast,
  hostId,
  groupId,
  threadId,
  tabId,
  isVisible,
  ownerRow,
  roomContext,
  fileContexts,
  roomLinks,
  roomRows,
  sessions,
  onStop,
  onReply,
  onLocateOriginal,
  scrollMessageToTop,
  isUnasked
}: BotGroupMessageItemProps): React.JSX.Element {
  return (
    <div className={isLast ? 'space-y-5 empty:hidden' : 'space-y-5 pb-6 empty:hidden'}>
      {message.detached ? null : ownerRow ? (
        <MessageRow
          message={ownerRow}
          expandSignal={false}
          structuredAttachments
          runtimeContext={roomContext?.runtimeContext ?? null}
          onScrollMessageToTop={scrollMessageToTop}
        />
      ) : message.fromItems && message.turns.length === 1 ? null : (
        <BotGroupPeerRequestLine message={message} />
      )}
      {hostId === 'local' &&
        message.turns.map((turn) => (
          <WorkspaceTurnStatus
            key={turn.operationId}
            groupId={groupId}
            threadId={threadId}
            messageId={message.rootRequestId ?? message.id}
            operationId={turn.operationId}
            name={turn.botName}
            label={turn.workspacePlan}
            actual={turn.workspaceActual}
            actualVerified={turn.workspaceActualVerified}
            executionPending={turn.workspaceExecutionPending}
            pending={turn.workspaceDeliveryPending}
            onLocateOriginal={onLocateOriginal}
          />
        ))}
      {message.turns.map((turn) => (
        <BotGroupTurn
          key={turn.operationId}
          hostId={hostId}
          groupId={groupId}
          threadId={threadId}
          turn={turn}
          line={message.fromItems && message.turns.length === 1 ? message : undefined}
          detached={message.detached}
          tabId={tabId}
          isVisible={isVisible}
          files={fileContexts.get(turn.botId) ?? null}
          roomLinks={roomLinks}
          roomRows={roomRows}
          session={sessions.get(turn.sessionId)}
          onStop={onStop}
          onReply={onReply}
          scrollMessageToTop={scrollMessageToTop}
        />
      ))}
      {hostId === 'local' &&
        !message.detached &&
        message.turns.map((turn) =>
          turn.workspaceResumeAvailable ? (
            <WorkspaceResume
              key={`resume-${turn.operationId}`}
              groupId={groupId}
              threadId={threadId}
              rootId={message.id}
              operationId={turn.operationId}
              name={turn.botName}
              originalWorkspace={turn.workspaceResumeContext?.originalWorkspace}
              currentPermission={turn.workspaceResumeContext?.currentPermission}
            />
          ) : null
        )}
      {message.remoteAsks?.map((ask) => (
        <BotGroupRemoteAsk key={ask.requestId} ask={ask} />
      ))}
      {isUnasked ? <BotGroupUnaskedLine /> : null}
    </div>
  )
}
