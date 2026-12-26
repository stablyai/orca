import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

/** The Orca account this window is signed in as; null signed out. */
export function signedInOrcaAccount(): string | null {
  return useAppStore.getState().orcaProfileAuthStatus?.cloud?.userId ?? null
}

/**
 * Whose connector a host's reads are as, for keeping one account's answer from another's: this
 * window's own account for its own host; a paired server keeps its own account, so its id stands in.
 */
export function hostConnectorAccount(hostId: ExecutionHostId): string | null {
  return hostId === LOCAL_EXECUTION_HOST_ID ? signedInOrcaAccount() : hostId
}

/** `hostConnectorAccount`, re-rendering when it changes. */
export function useHostConnectorAccount(hostId: ExecutionHostId | undefined): string | null {
  const own = useAppStoreKey('orcaProfileAuthStatus', (status) => status?.cloud?.userId ?? null)
  return hostId === undefined || hostId === LOCAL_EXECUTION_HOST_ID ? own : hostId
}

let counted: { account: string | null; changes: number } | null = null

/** How often this window signed in, out, or in as someone else since the first call. */
export function orcaAccountChanges(): number {
  if (!counted) {
    counted = { account: signedInOrcaAccount(), changes: 0 }
    subscribeAppStoreKeys(['orcaProfileAuthStatus'], orcaAccountChanges)
  }
  const account = signedInOrcaAccount()
  if (account !== counted.account) {
    counted = { account, changes: counted.changes + 1 }
  }
  return counted.changes
}
