import {
  KeptChatParams,
  UseAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { readAgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionRefusalError } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  claudeChatAccount,
  type ClaudeChatAccount
} from '../../../../claude/structured/launch/claude-chat-account'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { SqlAgentSessionJournal } from '../../../../native-chat/agent-session-journal/store/journal-sql-store'
import { moving } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  commitAccountMove,
  pendingAccountMove,
  provenAccountId
} from '../../../agent-session/records/agent-session-account-move'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { defineMethod, notShared } from '../../core'

/** A start can report a sign-out the account has no saved mark for yet; a later sign-in ends it. */
async function failedSignedOut(
  journal: SqlAgentSessionJournal,
  chat: ClaudeChatAccount,
  moved: boolean
): Promise<boolean> {
  const signedInAt = chat.router.savedAccount(chat.accountId ?? '')?.lastAuthenticatedAt ?? 0
  for (const { card } of await journal.queuedMessages.returned()) {
    const failure = readAgentSessionFailureFact(card.returnedRejection)
    // Before the move's first start, a kept failure is still about the account the chat left.
    const own =
      failure?.kind === 'notSignedIn' ||
      (failure?.keptAccount === 'signed_out' && !(moved && chat.selected))
    const sent = own && (await journal.reads.submission(card.consumedAs ?? card.messageId))
    if (sent && sent.submittedAt > signedInAt) {
      return true
    }
  }
  return false
}

/** Moves only this chat; its waiting message is then sent by the ordinary Send. */
export function moveKeptChat(
  host: StructuredAgentSessionHost,
  sessionId: string,
  accountId: string | null,
  workerActive: (sessionId: string) => boolean
): Promise<void> {
  return host.serialize(sessionId, async () => {
    const { store, hasOpenDispatch } = host.deps
    const record = store.requireWritableRecord(sessionId)
    const chat = claudeChatAccount(record)
    if (chat?.accountId === accountId && chat.reason !== 'removed') {
      return
    }
    const session = host.moveSession(sessionId)
    await commitAccountMove(store, record, { accountId }, () => {
      if (workerActive(sessionId) || hasOpenDispatch?.(record)) {
        throw agentSessionRefusalError('agent_session_operation_invalid', {
          reason: 'workerTaskOpen'
        })
      }
      if (
        chat?.reason !== 'removed' ||
        !chat.current() ||
        chat.router.hostSelection().hostPick?.id !== accountId ||
        (accountId !== null && !chat.router.savedAccount(accountId)) ||
        session?.child ||
        moving.has(session?.journal ?? record)
      ) {
        throw new Error('This chat or the selected account changed. Try again.')
      }
    })
  })
}

/** Once the first message runs on the new account, the others held for the old one wait their turn. */
export async function releaseKeptMessages(
  host: StructuredAgentSessionHost,
  sessionId: string,
  accountId: string | null,
  sent: string
): Promise<void> {
  const settled = await host.waitForSendSettlement(sessionId, sent, {
    until: 'dispatched',
    budgetMs: STRUCTURED_AGENT_SESSION_START_WAIT_MS,
    signal: host.moveSignal()
  })
  const value = settled?.value
  if (!value || !('submission' in value) || value.submission.dispatchState !== 'accepted') {
    return
  }
  await host.serialize(sessionId, async () => {
    const queue = host.moveSession(sessionId)?.journal.queuedMessages
    const record = host.deps.store.getRecord(sessionId)
    if (!queue || !record || provenAccountId(record) !== accountId) {
      return
    }
    for (const { card, editHeld } of await queue.returned()) {
      if (!editHeld) {
        await queue.steerWhenReady(card.messageId, true)
      }
    }
  })
}

export const KEPT_CHAT_METHODS = [
  defineMethod({
    name: 'accounts.keptChat',
    ...notShared('accounts-admin'),
    params: KeptChatParams,
    handler: async ({ sessionId }, ctx): Promise<KeptChatAccount | null> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId, true)
      const record = host.deps.store.getRecord(sessionId)
      const chat = record && claudeChatAccount(record)
      const journal = host.moveSession(sessionId)?.journal
      if (!chat || chat.accountId === null || !journal) {
        return null
      }
      const label = (id: string) =>
        getManagedAccountDisplayName(
          ctx.runtime.requireStore().getSettings().managedAccountDisplayNames,
          'claude',
          id
        ) ?? chat.router.savedAccount(id)?.email
      if (chat.reason === 'removed') {
        const id = chat.router.hostSelection().hostPick?.id ?? null
        return { state: 'removed', accountId: id, label: id === null ? undefined : label(id) }
      }
      const { accountId } = chat
      return chat.reason === 'signed_out' ||
        (await failedSignedOut(journal, chat, !!pendingAccountMove(record)))
        ? { state: 'signed_out', accountId, label: label(accountId) }
        : null
    }
  }),
  defineMethod({
    name: 'accounts.useAccount',
    ...notShared('accounts-admin'),
    params: UseAccountParams,
    handler: async ({ sessionId, accountId, sent }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      await (sent
        ? releaseKeptMessages(host, sessionId, accountId, sent)
        : moveKeptChat(
            host,
            sessionId,
            accountId,
            host.deps.hasActiveWorkerDispatch ?? (() => !!ctx.runtime.parts.orchestration.openedDb)
          ))
      return {}
    }
  })
]
