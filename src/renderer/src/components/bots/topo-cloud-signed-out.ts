// Whether a bot's Topo Cloud features wait on this window's Topo sign-in.
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostConnectorStatus } from '@/lib/bot-catalog'
import { topoCloudNeedsSignIn } from '../../../../shared/bots/host-topo-sign-in'
import type { TopoProfileAuthStatus } from '../../../../shared/topo-profiles/topo-profiles'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

function signedOut(status: TopoProfileAuthStatus | null): boolean {
  return status?.state === 'local' || status?.state === 'reconnect-required'
}

/** `useTopoCloudSignedOut` for code outside React. */
export function readTopoCloudSignedOut(hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): boolean {
  return (
    hostId === LOCAL_EXECUTION_HOST_ID && signedOut(useAppStore.getState().topoProfileAuthStatus)
  )
}

/**
 * Whether Topo Cloud features of `hostId`'s bots wait on this window's sign-in. Only this computer's:
 * Sign in here signs in this desktop, never a paired server.
 */
export function useTopoCloudSignedOut(hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): boolean {
  return useAppStoreKey(
    'topoProfileAuthStatus',
    (topoProfileAuthStatus) =>
      hostId === LOCAL_EXECUTION_HOST_ID && signedOut(topoProfileAuthStatus)
  )
}

/**
 * Whether this computer's bots wait on its Topo sign-in: signed out, or signed in with a sign-in Topo
 * Cloud refuses (its bots.list connector status), which only signing in again fixes.
 */
export function useTopoCloudNeedsSignIn(): boolean {
  const signedOut = useTopoCloudSignedOut(LOCAL_EXECUTION_HOST_ID)
  const connector = useBotHostConnectorStatus(LOCAL_EXECUTION_HOST_ID)
  return signedOut || topoCloudNeedsSignIn(connector)
}
