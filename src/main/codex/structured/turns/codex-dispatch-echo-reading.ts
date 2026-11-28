import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { CodexDispatchEchoes } from './codex-structured-dispatch-echo'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexItemTranslation,
  type CodexJournalTranslatorDeps
} from '../journal/codex-structured-journal-contracts'

function readCodexDispatchEcho(
  item: { type: string; id: string } & Record<string, unknown>,
  identity: AgentJournalItemIdentity,
  echoes?: CodexDispatchEchoes,
  sharedConnection = false
): { clientMessageId: string; providerIdentity: AgentJournalItemIdentity } | null {
  if (item.type !== 'userMessage' || identity.provider !== 'codex') {
    return null
  }
  const clientMessageId =
    typeof item.clientId === 'string' && item.clientId.length > 0
      ? item.clientId
      : echoes?.receipt(identity, item.content)
  return typeof clientMessageId === 'string' &&
    clientMessageId.length > 0 &&
    (!sharedConnection || echoes?.ownsEcho(clientMessageId) === true)
    ? { clientMessageId, providerIdentity: identity }
    : null
}

export function routeCodexLiveUserMessage(
  item: Parameters<typeof readCodexDispatchEcho>[0],
  identity: AgentJournalItemIdentity,
  deps: Pick<CodexJournalTranslatorDeps, 'externalUserMessages' | 'dispatchEchoes'>,
  method: string
): CodexItemTranslation | null {
  const external = deps.externalUserMessages?.() === true
  const echo = readCodexDispatchEcho(item, identity, deps.dispatchEchoes, external)
  // Local sends already have a submission row. Other clients' completed messages need one.
  return echo || !external || method !== 'item/completed'
    ? { handled: true, admission: CODEX_JOURNAL_ADMITTED, ...(echo ? { dispatchEcho: echo } : {}) }
    : null
}
