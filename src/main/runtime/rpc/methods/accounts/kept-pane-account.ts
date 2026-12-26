import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  claudeLoginState,
  type ClaudeChatAccount
} from '../../../../claude/structured/launch/claude-chat-account'
import {
  joinNamedPane,
  keptPaneChat,
  startNamedPane
} from '../../../terminal/launch/claude-kept-pane'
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
  if (!kept || kept.chat.accountId === null || !(kept.refused || kept.loginFailed)) {
    return null
  }
  const { chat, session, refused } = kept
  const removed = chat.reason === 'removed'
  const accountId = removed ? (chat.router.hostSelection().hostPick?.id ?? null) : chat.accountId
  const marked =
    accountId !== null && chat.router.savedAccount(accountId)?.signedOutAt !== undefined
  const login = marked ? 'signed_out' : await claudeLoginState(chat.router, accountId)
  // Not proven signed out is not signed in: half a login or an unknown one starts nothing.
  const state = removed && login !== 'signed_out' ? 'removed' : login
  // A running Claude needs nobody's help once its account is back, nor for a removed one.
  if (!state || (!refused && (removed || state !== 'signed_out'))) {
    return null
  }
  return { ...namedKeptAccount(runtime, state, chat, accountId), conversationId: session.id }
}

const CHANGED = 'This terminal or its account changed. Try again.'

/** Starts a refused pane on the account named, or nothing at all. */
export async function continueKeptPane(
  runtime: OrcaRuntimeService,
  input: { worktreeId: string; paneKey: string; conversationId: string; accountId: string | null },
  full: boolean
): Promise<void> {
  const { worktreeId, paneKey, conversationId: sessionId, accountId } = input
  const start = { sessionId, accountId }
  const pane = parsePaneKey(paneKey)
  const kept = joinNamedPane(paneKey, start) ? undefined : await keptPaneChat(runtime, paneKey)
  const running = joinNamedPane(paneKey, start)
  if (running) {
    await running
    return
  }
  // Another window's press or sign-in started it already.
  if (kept && !kept.refused && kept.session.id === sessionId) {
    return
  }
  const removed = kept?.chat.reason === 'removed'
  const current =
    kept && (removed ? kept.chat.router.hostSelection().hostPick?.id : kept.chat.accountId)
  if (
    !pane ||
    running === false ||
    !kept?.refused ||
    kept.session.id !== sessionId ||
    current !== accountId
  ) {
    throw new Error(CHANGED)
  }
  const account = accountId === null ? null : kept.chat.router.savedAccount(accountId)
  if (!account && !(removed && account === null)) {
    throw new Error(CHANGED)
  }
  if (account?.signedOutAt !== undefined || (removed && full)) {
    throw new Error(
      `The account is ${account?.signedOutAt === undefined ? 'out of usage' : 'signed out'}.`
    )
  }
  await startNamedPane(paneKey, { sessionId, accountId, selected: removed }, () =>
    runtime.parts.restoredPanes.ensureRestoredPaneStarted(
      { worktreeId, ...pane },
      { byLayoutCommand: true, wslUserAct: true }
    )
  )
}
