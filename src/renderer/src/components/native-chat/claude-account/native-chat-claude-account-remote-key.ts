import type { OwnerAccountsState } from '@/runtime/provider-accounts/observations/owner-accounts-stream'

/** What on a paired host can move a chat's account: its Claude roster, names and selection, and
 *  which folder each account launches from (an account signing in to its own folder stops borrowing
 *  System default's). Usage updates on the same stream leave it unchanged, so they cause no re-read. */
export function remoteClaudeAccountsKey(state: OwnerAccountsState | null): string {
  if (!state?.snapshot) {
    return state?.failure ?? 'pending'
  }
  const { accounts, activeAccountId, activeAccountIdsByRuntime, systemDefaultEmail } =
    state.snapshot.claude
  return JSON.stringify([
    state.failure === 'unreachable',
    activeAccountId,
    activeAccountIdsByRuntime?.host ?? null,
    systemDefaultEmail ?? null,
    // The host matches a saved account to System default's login by organization as well as email.
    state.snapshot.claude.systemDefaultOrganizationUuid ?? null,
    state.snapshot.claude.systemDefaultHome ?? null,
    accounts.map((account) => [
      account.id,
      account.email,
      account.displayName ?? null,
      // Bumped by a sign-in or a login change, as the local roster key is.
      account.updatedAt,
      account.home ?? null,
      account.runsOnSystemDefault ?? false,
      account.needsSignIn ?? false
    ])
  ])
}
