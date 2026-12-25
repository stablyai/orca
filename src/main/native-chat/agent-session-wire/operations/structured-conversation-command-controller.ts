import { watchChatSwitchSend } from '../../../telemetry/native-chat-switch-outcome'
import { conversationCommandInFlight } from './structured-conversation-command-admission'
import { sendStructuredAgentSessionTurn } from './structured-agent-session-host-mutations'
import {
  runStructuredConversationCommand,
  type ConversationCommandParams
} from './structured-conversation-command'
import { runStructuredCompaction } from './structured-conversation-compaction'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

const heldSendKey = (sessionId: string, operationId: string) =>
  JSON.stringify([sessionId, operationId])

export class StructuredConversationCommandController {
  /** Clear changes send context; compaction instead queues ahead of later sends. */
  readonly pending = new Map<string, { key: string; count: number }>()
  /** Counted, as a retry can run under the same id. */
  private readonly heldSends = new Map<string, number>()
  constructor(
    private readonly context: () => StructuredAgentSessionMutationContext,
    private readonly host: Pick<StructuredAgentSessionHost, 'waitForSendSettlement'>
  ) {}
  /** Refuse only first-run sends during clear; recorded IDs still replay their answers. */
  send = async (
    caller: StructuredAgentSessionCaller,
    params: Parameters<typeof sendStructuredAgentSessionTurn>[2]
  ): ReturnType<typeof sendStructuredAgentSessionTurn> => {
    const { sessionId, clientOperationId } = params.envelope
    const key = heldSendKey(sessionId, clientOperationId)
    this.heldSends.set(key, (this.heldSends.get(key) ?? 0) + 1)
    try {
      return await watchChatSwitchSend(
        () => this.context().deps.store.getRecord(sessionId),
        caller,
        params,
        (asked) =>
          sendStructuredAgentSessionTurn(this.context(), caller, params, {
            clearInFlight: this.pending.has(sessionId),
            asked
          })
      )
    } finally {
      const left = (this.heldSends.get(key) ?? 0) - 1
      if (left > 0) {
        this.heldSends.set(key, left)
      } else {
        this.heldSends.delete(key)
      }
    }
  }

  /** A send still running may have recorded nothing yet, even off the chat's lane. */
  holdsSend = (sessionId: string, operationId: string): boolean =>
    this.heldSends.has(heldSendKey(sessionId, operationId))

  run = (caller: StructuredAgentSessionCaller, params: ConversationCommandParams) => {
    if (params.command === 'compact') {
      return runStructuredCompaction(this.context(), this.host, caller, params, {
        clearInFlight: this.pending.has(params.envelope.sessionId)
      })
    }
    const key = JSON.stringify([caller.callerKey, params.envelope.clientOperationId])
    const pending = this.pending.get(params.envelope.sessionId)
    if (pending && pending.key !== key) {
      return Promise.resolve({ ok: false as const, refusal: conversationCommandInFlight() })
    }
    const entry = pending ?? { key, count: 0 }
    entry.count++
    this.pending.set(params.envelope.sessionId, entry)
    return runStructuredConversationCommand(this.context(), caller, params).finally(() => {
      if (--entry.count === 0 && this.pending.get(params.envelope.sessionId) === entry) {
        this.pending.delete(params.envelope.sessionId)
      }
      // Refusals may write no row; wake drafts without waiting for an unrelated commit.
      this.context().wakeQueuedDrain?.(params.envelope.sessionId)
    })
  }
}
