import type { ChatMailPlace } from '../../../shared/connectors/external-conversation-link'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { createStructuredMailboxPointerHost } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type {
  StructuredMailFollowUp,
  StructuredMailItemOwner,
  StructuredMailReportItem,
  StructuredMailTargetRouter
} from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { MessageRow } from '../orchestration/db/orchestration-records'
import { RuntimeConstructionServices } from './runtime-construction-services'

/** Bot hooks the construction classes call; later runtime classes implement them. */
export abstract class RuntimeBotConstructionHooks extends RuntimeConstructionServices {
  abstract ensureStructuredAgentSessionHost(): Promise<void>

  // Group rules for group sessions' mail; read lazily, as the base builds its mail delivery first.
  protected structuredMailOwner?(): Parameters<typeof createStructuredMailboxPointerHost>[0]

  // What a chat's mail offers in place of `[Reply:]`, by the rule `reply` applies to bot mail.
  protected structuredMailReplyFollowUp?: StructuredMailFollowUp

  // The open item a finished worker's report was started for, from this host's item store.
  protected structuredMailReportItem?: StructuredMailReportItem

  // The owning bot of Orca-authored item mail, read synchronously from persisted payload metadata.
  protected structuredMailItemOwner?: StructuredMailItemOwner

  // Routes eligible item mail and item-origin worker reports into item-scoped work sessions.
  protected structuredMailRouteTarget?: StructuredMailTargetRouter
  protected structuredMailMayRouteTarget?: (
    db: OrchestrationDb,
    message: MessageRow,
    targetSessionId: string
  ) => boolean
  protected onStructuredSessionForgotten?: (sessionId: string) => void

  protected structuredMailRoutingDeps() {
    return {
      routeTarget: (i: Parameters<StructuredMailTargetRouter>[0]) =>
        this.structuredMailRouteTarget?.(i) ?? Promise.resolve(null),
      mayRouteTarget: (db: OrchestrationDb, m: MessageRow, s: string) =>
        this.structuredMailMayRouteTarget?.(db, m, s) ?? false,
      onSessionForgotten: (s: string) => this.onStructuredSessionForgotten?.(s)
    }
  }

  // The chat's bound conversation and whether its answer to this mail lands there; null if unbound.
  protected chatConversationPlace?(
    sessionId: string,
    from: AgentMessageSource
  ): ChatMailPlace | null
}
