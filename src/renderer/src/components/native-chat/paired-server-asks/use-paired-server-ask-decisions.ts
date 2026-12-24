import { toast } from 'sonner'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { pairedServerAskEntryKey } from './sender-chat-paired-server-asks'

/** A server's prompt answers once, allow or not_now; an older host's card once, always or deny. */
export type PairedServerAskDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

const NONE_SUBMITTING: ReadonlyMap<string, PairedServerAskDecision> = new Map()

/** Decisions still being sent, kept with the chat tab: a chat released mid-answer returns with its buttons held. */
export function usePairedServerAskDecisions(): {
  submitting: ReadonlyMap<string, PairedServerAskDecision>
  decide: (
    hostId: ExecutionHostId,
    card: PairedServerAskCard,
    decision: PairedServerAskDecision
  ) => void
} {
  const [submitting, setSubmitting] = useNativeChatViewState(
    'paired-asks-submitting',
    NONE_SUBMITTING
  )
  const decide = (
    hostId: ExecutionHostId,
    card: PairedServerAskCard,
    decision: PairedServerAskDecision
  ): void => {
    const key = pairedServerAskEntryKey(hostId, card.messageId)
    setSubmitting((current) => new Map(current).set(key, decision))
    // On the receiving computer's host, which holds the prompt; every open surface clears once answered.
    callRuntimeRpc(botHostTarget(hostId), 'pairedServerAsks.decide', {
      messageId: card.messageId,
      decision
    })
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() =>
        setSubmitting((current) => {
          const next = new Map(current)
          next.delete(key)
          return next.size === 0 ? NONE_SUBMITTING : next
        })
      )
  }
  return { submitting, decide }
}
