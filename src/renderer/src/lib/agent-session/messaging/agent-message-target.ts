import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** An agent open in a workspace's own tab, so never a bot chat. */
export type AgentTabMessageTarget = Exclude<AgentMessageTarget, { kind: 'bot-chat' }>

export type AgentMessageTarget =
  | { kind: 'terminal'; tabId: string; leafId: string; worktreeId?: string }
  | {
      kind: 'structured-session'
      sessionId: string
      worktreeId?: string
      runtimeTarget?: RuntimeClientTarget
      delivery?: 'queue-if-active'
    }
  | {
      kind: 'bot-chat'
      botId: string
      hostId: ExecutionHostId
      /** Resolved chat session id; null opens or creates the bot's Home Chat before sending. */
      sessionId: string | null
      worktreeId: string
    }
