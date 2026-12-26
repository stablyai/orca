import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  claudeSignedOut,
  type ClaudeChatAccount
} from '../../../../claude/structured/launch/claude-chat-account'
import { continueOnAccount, keptPaneChat } from '../../../terminal/launch/claude-kept-pane'
import type { OrcaRuntimeService } from '../../../orca-runtime'

export function namedKeptAccount(
  runtime: OrcaRuntimeService,
  state: KeptChatAccount['state'],
  { router }: ClaudeChatAccount,
  accountId: string | null
): KeptChatAccount {
  const names = runtime.requireStore().getSettings().managedAccountDisplayNames
  const name = accountId && getManagedAccountDisplayName(names, 'claude', accountId)
  return {
    state,
    accountId,
    label: name || (accountId ? router.savedAccount(accountId)?.email : undefined)
  }
}

/** What a pane's title bar says about the account its Claude conversation kept. */
export async function keptPaneAccount(
  runtime: OrcaRuntimeService,
  paneKey: string
): Promise<KeptChatAccount | null> {
  const kept = await keptPaneChat(runtime, paneKey)
  if (!kept || kept.chat.accountId === null) {
    return null
  }
  const { chat, reportedAt = 0 } = kept
  const removed = chat.reason === 'removed'
  const accountId = removed ? (chat.router.hostSelection().hostPick?.id ?? null) : chat.accountId
  const account = accountId ? chat.router.savedAccount(accountId) : undefined
  // A running Claude reports a sign-out before any saved mark; a later sign-in ends it.
  const signedOut =
    !!account &&
    (account.signedOutAt !== undefined ||
      (!removed && reportedAt > account.lastAuthenticatedAt) ||
      (await claudeSignedOut(chat.router, account.id)))
  return signedOut || removed
    ? namedKeptAccount(runtime, signedOut ? 'signed_out' : 'removed', chat, accountId)
    : null
}

/** Runs the pane's ordinary start, which every other press, window or reconnect of it shares. */
export async function continueKeptPane(
  runtime: OrcaRuntimeService,
  input: { worktreeId: string; paneKey: string; accountId: string | null },
  full: boolean
): Promise<void> {
  const { worktreeId, paneKey, accountId } = input
  const pane = parsePaneKey(paneKey)
  const kept = await keptPaneChat(runtime, paneKey)
  if (!pane) {
    throw new Error('This terminal is no longer open.')
  }
  const start = () =>
    runtime.ensureRestoredPaneStarted(
      { worktreeId, ...pane },
      { byLayoutCommand: true, wslUserAct: true }
    )
  if (kept?.chat.reason !== 'removed') {
    await start()
    return
  }
  const { router } = kept.chat
  const account = accountId === null ? null : router.savedAccount(accountId)
  if (account === undefined || router.hostSelection().hostPick?.id !== accountId) {
    throw new Error('The selected account changed. Try again.')
  }
  if (account?.signedOutAt !== undefined || full) {
    throw new Error(`The selected account is ${full ? 'out of usage' : 'signed out'}.`)
  }
  await continueOnAccount(kept.session.id, accountId, start)
}
