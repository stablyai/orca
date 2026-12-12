import type { StructuredAgentSessionFirstMessage } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { reserveRequestFor } from './structured-agent-session-attach'

export type StructuredAgentSessionCreateOptions = {
  /** Plugin handoff re-approval, checked after preparation and before durable ownership, then again
   *  synchronously right before each durable write, since an await precedes each of them. */
  beforeEffect?: () => void
  firstMessage?: StructuredAgentSessionFirstMessage
  /** Saved with the record as the user's own name, so automatic naming never runs for it. */
  userConversationName?: string
  /** In-process callers may reject background work after preparation without taking its slot;
   *  awaited right before the opening message, and a throw sends nothing. */
  beforeFirstMessage?: () => void | Promise<void>
  /** Asked synchronously after the last await, right before the new chat is registered and its
   *  delivery woken; false withdraws the opening message, which then never reaches the agent. */
  beforeDelivery?: () => boolean
  hostLaunchDirectory?: string
  catalogModels?: Parameters<typeof reserveRequestFor>[0]['models']
  /** Publish after durable creation, before agent delivery starts. */
  publishTab?: () => Promise<void>
}

/** What an in-process caller may give its create, beyond what any client can. */
export type InProcessCreateOptions = Pick<
  StructuredAgentSessionCreateOptions,
  'userConversationName' | 'beforeFirstMessage' | 'beforeDelivery'
>

/** What the create asks of its host: the caller's approval, then the launch directory and the
 *  catalog models the chat prepared, each left out when it has none. */
export function structuredAgentSessionHostOptions(
  beforeEffect: (() => void) | undefined,
  prepared: Pick<StructuredAgentSessionCreateOptions, 'hostLaunchDirectory' | 'catalogModels'>
): StructuredAgentSessionCreateOptions {
  return {
    ...(beforeEffect ? { beforeEffect } : {}),
    ...(prepared.hostLaunchDirectory ? { hostLaunchDirectory: prepared.hostLaunchDirectory } : {}),
    ...(prepared.catalogModels ? { catalogModels: prepared.catalogModels } : {})
  }
}
