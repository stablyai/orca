import { useCallback, useEffect, useState } from 'react'
import { watchProviderAccounts } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type QuiboClaudeLogin =
  | { kind: 'checking' }
  | { kind: 'unreadable' }
  | { kind: 'signed-in'; email: string | null }
  /** The account in use needs a new sign-in. */
  | { kind: 'expired'; email: string | null }
  | { kind: 'signed-out' }
  /** No account in use here, and Claude Code's own login cannot be checked. */
  | { kind: 'unknown' }

type Reading = { target: RuntimeClientTarget; claude: ClaudeRateLimitAccountsState | null }

function toLogin(reading: Reading | null): QuiboClaudeLogin {
  if (!reading) {
    return { kind: 'checking' }
  }
  const { claude } = reading
  if (!claude) {
    return { kind: 'unreadable' }
  }
  const active = claude.accounts.find(({ id }) => id === claude.activeAccountId)
  if (active) {
    return { kind: active.needsSignIn ? 'expired' : 'signed-in', email: active.email }
  }
  const email = claude.systemDefaultEmail ?? null
  switch (claude.systemDefaultNeedsSignIn) {
    case 'missing':
      return { kind: 'signed-out' }
    case 'expired':
      return { kind: 'expired', email }
    case undefined:
      return email ? { kind: 'signed-in', email } : { kind: 'unknown' }
  }
}

export type QuiboClaudeLoginState = {
  login: QuiboClaudeLogin
  accounts: ClaudeRateLimitAccountsState['accounts']
  /** The state that a sign-in or a switch answered with. */
  apply: (claude: ClaudeRateLimitAccountsState) => void
  reload: () => void
}

/** The Claude login of one computer, read again each time `watching` starts. */
export function useQuiboClaudeLogin(
  target: RuntimeClientTarget,
  watching: boolean
): QuiboClaudeLoginState {
  const [reading, setReading] = useState<Reading | null>(null)
  const [revision, setRevision] = useState(0)
  const current = reading?.target === target ? reading : null
  useEffect(() => {
    if (!watching) {
      return
    }
    const watcher = watchProviderAccounts(target, {
      onSnapshot: ({ claude, failedProviders }) =>
        setReading({ target, claude: failedProviders?.includes('claude') ? null : claude }),
      // A failure after an answer leaves that answer in place.
      onError: () =>
        setReading((previous) =>
          previous?.target === target ? previous : { target, claude: null }
        )
    })
    return () => watcher.close()
  }, [target, watching, revision])
  return {
    login: toLogin(current),
    accounts: current?.claude?.accounts ?? [],
    apply: useCallback((claude) => setReading({ target, claude }), [target]),
    reload: useCallback(() => {
      setReading(null)
      setRevision((value) => value + 1)
    }, [])
  }
}
