import { useCallback, useMemo } from 'react'
import { signInToClaudeAccount } from '@/lib/provider-accounts/claude-account-sign-in'
import { signInToCodexAccount } from '@/lib/provider-accounts/codex-account-sign-in'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import {
  beginClaudeAccountSignIn,
  endClaudeAccountSignIn,
  useClaudeAccountSigningIn
} from './claude-account-sign-in-pending'
import type { NativeChatSignIn } from './native-chat-host-setup'

const SIGN_IN_TO_ACCOUNT = { claude: signInToClaudeAccount, codex: signInToCodexAccount }

/** Offer selected-account sign-in until successful, then report signed in until the failure or failure-row count changes. */
export function useManagedAccountSignIn(
  provider: keyof typeof SIGN_IN_TO_ACCOUNT,
  accountId: string | null,
  failure: unknown,
  failureRows: number
): NativeChatSignIn | null {
  // Per account, read synchronously: the notice and a transcript row both sign in, and a second press from any
  // view, a remounted one included, would cancel the first login.
  const signingIn = useClaudeAccountSigningIn(accountId)
  // Kept with the chat tab: a sign-in that finishes while the chat is switched away still shows on return.
  // Keyed by account, so signing in a second one keeps the first one's result.
  const [signedInFor, setSignedInFor] = useNativeChatViewState<{
    accountId: string
    failure: unknown
    rows: number
  } | null>(accountId ? `claude-signed-in:${accountId}` : undefined, null)
  const signIn = useCallback(() => {
    if (!accountId || !beginClaudeAccountSignIn(accountId)) {
      return
    }
    void SIGN_IN_TO_ACCOUNT[provider](accountId)
      .then((signedIn) => {
        // Why Claude only: Codex chats don't count failure rows, so a later failure couldn't clear it.
        if (signedIn && provider === 'claude') {
          setSignedInFor({ accountId, failure, rows: failureRows })
        }
      })
      .finally(() => endClaudeAccountSignIn(accountId))
  }, [provider, accountId, failure, failureRows, setSignedInFor])
  const signedInSinceFailure =
    signedInFor !== null &&
    signedInFor.accountId === accountId &&
    signedInFor.failure === failure &&
    signedInFor.rows === failureRows
  // Why memoized: rows read it through context, and a chat re-renders on every streamed token.
  return useMemo(
    () => (accountId ? { signingIn, signedIn: signedInSinceFailure, signIn } : null),
    [accountId, signedInSinceFailure, signingIn, signIn]
  )
}
