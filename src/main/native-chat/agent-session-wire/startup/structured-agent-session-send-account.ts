import type { AgentSessionAccountHome as Home } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionAttachContext as Context } from '../acquisition/structured-agent-session-attach-context'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'

const accounts = new WeakMap<AgentSessionJournal, Map<string, Home>>()

export function sendReplayAccount(journal: AgentSessionJournal, id: string) {
  return accounts.get(journal)?.get(id)
}

export function pinSendReplayAccount(context: Context, sessionId: string, id: string, home: Home) {
  const journal = context.sessions.get(sessionId)!.journal
  let pins = accounts.get(journal)
  if (!pins) {
    const owned = new Map([[id, home]])
    pins = owned
    accounts.set(journal, owned)
    let stop = () => {}
    stop = context.sessions.observeConversationPublications(sessionId, {
      next: (hint) => {
        if (hint.kind === 'detach' || hint.kind === 'end') {
          owned.clear()
        } else {
          for (const dispatch of hint.commit?.publication?.promptDispatches ?? []) {
            if (dispatch.state === 'accepted' || dispatch.state === 'rejected') {
              owned.delete(dispatch.clientMessageId)
            }
          }
        }
        if (!owned.size) {
          stop()
          accounts.delete(journal)
        }
      },
      error: () => {}
    })
  }
  const original = pins.get(id) ?? home
  pins.set(id, original)
  return original
}
