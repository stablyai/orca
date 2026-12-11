import { toast } from 'sonner'
import { callBotRpc } from '@/lib/bot-hosts'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import type { Bot } from '../../../../../shared/bot-types'
import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'

/** A server's prompt answers allow or not_now; an older host's per-message card once, always or deny. */
export type PairedServerAskDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

const NONE_SUBMITTING: ReadonlyMap<string, PairedServerAskDecision> = new Map()

/** Decisions still being sent, kept with the chat tab: a chat released mid-answer returns with its buttons held. */
export function usePairedServerAskDecisions(bot: Bot): {
  submitting: ReadonlyMap<string, PairedServerAskDecision>
  decide: (card: PairedServerAskCard, decision: PairedServerAskDecision) => void
} {
  const [submitting, setSubmitting] = useNativeChatViewState(
    'paired-asks-submitting',
    NONE_SUBMITTING
  )
  const decide = (card: PairedServerAskCard, decision: PairedServerAskDecision): void => {
    setSubmitting((current) => new Map(current).set(card.messageId, decision))
    // On the agent's own host, which holds the prompt; the list drops it once answered anywhere.
    callBotRpc(bot, 'pairedServerAsks.decide', { messageId: card.messageId, decision })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error))
      )
      .finally(() =>
        setSubmitting((current) => {
          const next = new Map(current)
          next.delete(card.messageId)
          return next.size === 0 ? NONE_SUBMITTING : next
        })
      )
  }
  return { submitting, decide }
}
