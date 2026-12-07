import { useAppStore } from '@/store'
import {
  useBotHostOrcaAccount,
  useBotHostOrcaAccountReading,
  useBotHostOrcaAccountSettled
} from './bot-host-orca-account'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

/** The Orca account this window is signed in as; null signed out. */
export function signedInOrcaAccount(): string | null {
  return useAppStore.getState().orcaProfileAuthStatus?.cloud?.userId ?? null
}

/** Reactive host Orca account read; `settled` stays false on a paired host until its current read lands with a known account state. */
export function useHostOrcaAccount(hostId: ExecutionHostId): {
  userId: string | null
  settled: boolean
} {
  const localUserId = useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.userId ?? null)
  const remoteAccount = useBotHostOrcaAccount(hostId)
  const remoteSettled = useBotHostOrcaAccountSettled(hostId)
  const remoteReading = useBotHostOrcaAccountReading(hostId)
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return { userId: localUserId, settled: true }
  }
  const userId = remoteAccount?.state === 'signed-in' ? (remoteAccount.userId ?? null) : null
  const settled =
    remoteSettled &&
    !remoteReading &&
    remoteAccount !== null &&
    (remoteAccount.state !== 'signed-in' || userId !== null)
  return { userId, settled }
}

/** Reactive signed-in Orca user id for `hostId` (local desktop or paired server); null signed out. */
export function useHostOrcaAccountUserId(hostId: ExecutionHostId): string | null {
  return useHostOrcaAccount(hostId).userId
}

/**
 * Whose connector a host's reads are as, for keeping one account's answer from another's: this
 * window's own account for its own host; a paired server keeps its own account, so its id stands in.
 */
export function hostConnectorAccount(hostId: ExecutionHostId): string | null {
  return hostId === LOCAL_EXECUTION_HOST_ID ? signedInOrcaAccount() : hostId
}
