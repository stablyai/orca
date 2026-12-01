// Mail a bot-request card already shows (its answer, or Orca's word that none came): the chat folds
// the "Message from" notice for it into the card rather than drawing the mailbox pointer.
import { useSyncExternalStore } from 'react'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { mailNoticeMessageIds } from '../../../../shared/bots/bot-request-card-view'

let folded: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

export function foldBotRequestMail(ids: readonly string[]): void {
  const fresh = ids.filter((id) => !folded.has(id))
  if (fresh.length === 0) {
    return
  }
  folded = new Set([...folded, ...fresh])
  for (const listener of listeners) {
    listener()
  }
}

const EMPTY: ReadonlySet<string> = new Set()

export function useBotRequestFoldedMail(enabled: boolean): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => (enabled ? folded : EMPTY))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether every message a mail notice points at is shown on a request card. */
export function useFoldedIntoBotRequest(from: AgentMessageSource | undefined): boolean {
  const mail = mailNoticeMessageIds(from)
  // The row's own answer is the snapshot, so a fold elsewhere re-renders no other row.
  return useSyncExternalStore(
    subscribe,
    () => mail.length > 0 && mail.every((messageId) => folded.has(messageId))
  )
}
