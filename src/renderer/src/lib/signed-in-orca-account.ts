import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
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

const accountListeners = new Set<() => void>()
let shownAccount: string | null = null
let watching = false

/** Calls `listener` when this window signs in, out, or in as someone else. Starts on first use, not
 *  import: importers may mock the store. */
export function onSignedInOrcaAccountChange(listener: () => void): () => void {
  if (!watching) {
    watching = true
    shownAccount = signedInOrcaAccount()
    subscribeAppStoreKeys(['orcaProfileAuthStatus'], () => {
      const account = signedInOrcaAccount()
      if (account !== shownAccount) {
        shownAccount = account
        Array.from(accountListeners).forEach((notify) => notify())
      }
    })
  }
  accountListeners.add(listener)
  return () => accountListeners.delete(listener)
}
