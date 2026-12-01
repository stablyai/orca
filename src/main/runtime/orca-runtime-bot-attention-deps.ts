import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import type { WiredBot } from '../bots/bot-structured-session-wiring'
import type { BotSessionHooks } from '../bots/bot-turn-ended'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import type { RuntimeStore } from './construction/runtime-store-contract'

type Muted = Parameters<typeof isStructuredAttentionMuted>

/** Builds phone-attention muting and room lookup callbacks for a host's bots. */
export function buildBotAttentionDeliveryDeps(host: {
  readonly getStore: () => RuntimeStore | null
  readonly isWorkspaceNotificationMuted: (workspaceId: string) => boolean
  readonly botsByHomeList: (workspaceId: string | null | undefined) => readonly WiredBot[]
  readonly readBotWorkspacePlace: (
    workspaceId: string,
    executionHostId?: ExecutionHostId
  ) => BotWorkspacePlace
  readonly getBotSessions: () => BotSessionHooks
}) {
  const isWorkspaceMuted = (id: string) => host.isWorkspaceNotificationMuted(id)
  return {
    isMuted: (scope: Muted[1], news: Muted[2]) =>
      isStructuredAttentionMuted(
        { isWorkspaceMuted, bots: () => host.botsByHomeList(scope.workspaceId) },
        scope,
        news
      ),
    readBotWorkspacePlace: (scope: Muted[1]) =>
      host.readBotWorkspacePlace(scope.workspaceId, scope.executionHostId),
    readBotGroupRoom: (sessionId: string) => host.getBotSessions().groupRoomOf(sessionId),
    repliesInSlack: (id: string) => {
      const store = host.getStore()
      return !!store && sessionRepliesInSlack(store, id)
    }
  }
}
