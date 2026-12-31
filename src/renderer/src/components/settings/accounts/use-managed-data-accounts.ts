import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '#shared/errors/error-message'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProviderAccountsOwnerKey } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

type Loaded = {
  owner: string
  accounts: Partial<Record<ManagedDataAccountProvider, ManagedDataAccountsState>>
  error: string | null
}

export type ManagedDataAccounts = Omit<Loaded, 'owner'> & {
  reload: () => Promise<void>
  apply: (provider: ManagedDataAccountProvider, state: ManagedDataAccountsState) => void
}

/** The saved OpenCode, Devin and Muse profiles of one machine. The page holds them, not their rows,
 *  because a search can hide the rows. */
export function useManagedDataAccounts(target: RuntimeClientTarget): ManagedDataAccounts {
  const owner = getProviderAccountsOwnerKey(target)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [loaded, setLoaded] = useState<Loaded>({ owner, accounts: {}, error: null })
  // The newest read; an older answer, or one for another machine, is dropped. `changed` names the
  // providers a pick or removal has answered for since it began, whose accounts it may not know yet.
  const latest = useRef<{ owner: string; changed: Set<ManagedDataAccountProvider> } | null>(null)
  const read = useCallback(
    async (quiet: boolean): Promise<void> => {
      const request = { owner, changed: new Set<ManagedDataAccountProvider>() }
      latest.current = request
      try {
        const accounts = await callRuntimeRpc(
          environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
          'accounts.listData'
        )
        if (request === latest.current) {
          setLoaded((known) => ({
            owner,
            accounts: {
              ...accounts,
              ...Object.fromEntries(
                [...request.changed].map((provider) => [provider, known.accounts[provider]])
              )
            },
            error: null
          }))
        }
      } catch (cause) {
        if (request === latest.current) {
          setLoaded((known) => {
            const accounts = known.owner === owner ? known.accounts : {}
            return quiet && Object.keys(accounts).length > 0
              ? known
              : { owner, accounts, error: errorMessage(cause) }
          })
        }
      }
    },
    [owner, environmentId]
  )
  useEffect(() => {
    void read(false)
    // Another window or the CLI may have changed them meanwhile.
    const onFocus = (): void => void read(true)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      latest.current = null
    }
  }, [read])
  const current = loaded.owner === owner
  return {
    accounts: current ? loaded.accounts : {},
    error: current ? loaded.error : null,
    reload: () => read(false),
    apply: (provider, state) => {
      if (latest.current?.owner !== owner) {
        return
      }
      latest.current.changed.add(provider)
      setLoaded((known) => ({
        owner,
        accounts: { ...(known.owner === owner ? known.accounts : {}), [provider]: state },
        error: null
      }))
    }
  }
}
