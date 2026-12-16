import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { BrowserProfileClearDefaultCookiesResult } from '../../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BrowserSliceGet } from '../browser-slice-contract'

const CLEAR_TIMEOUT_MS = 15_000

/** Clear the server's profile and the desktop jar for its client-hosted pages. */
export async function clearPairedServerProfileCookies(
  get: BrowserSliceGet,
  hostId: ExecutionHostId,
  environmentId: string,
  profileId: string,
  pairingRevision: number | undefined,
  /** False for an older server, which clears only Default (browser.profileClearDefaultCookies). */
  anyProfile: boolean
): Promise<boolean | 'server-only' | 'desktop-only'> {
  const pairedId = pairingEnvironmentId(environmentId)
  const currentRevision = () => getRuntimeEnvironmentRevision(pairedId)
  if (
    pairingRevision === undefined ||
    pairingRevision !== currentRevision() ||
    (!anyProfile && profileId !== 'default')
  ) {
    return false
  }
  const rpcOptions = {
    timeoutMs: CLEAR_TIMEOUT_MS,
    expectedEnvironmentPairingRevision: pairingRevision
  }
  const clearServer = async (): Promise<boolean> => {
    if (!anyProfile) {
      return (
        await callRuntimeRpc<BrowserProfileClearDefaultCookiesResult>(
          { kind: 'environment', environmentId },
          'browser.profileClearDefaultCookies',
          undefined,
          rpcOptions
        )
      ).cleared
    }
    // The executor id proves the profile id still names this server's profile, not a re-paired one's.
    const listing = await get().fetchBrowserSessionProfiles(hostId)
    if (
      !listing?.executorRuntimeId ||
      listing.pairingRevision !== pairingRevision ||
      pairingRevision !== currentRevision() ||
      !listing.profiles.some((profile) => profile.id === profileId)
    ) {
      return false
    }
    return (
      await callRuntimeRpc<BrowserProfileClearDefaultCookiesResult>(
        { kind: 'environment', environmentId },
        'browser.profileClearCookies',
        { profileId, executorRuntimeId: listing.executorRuntimeId },
        rpcOptions
      )
    ).cleared
  }
  // A profile RPC reaches the distro, but its streamed pages use the paired Windows desktop's jar.
  if (pairedId !== environmentId) {
    return (await clearServer().catch(() => false)) && 'server-only'
  }
  const [clientCleared, serverCleared] = await Promise.all([
    window.api.browser
      .sessionClearCookiesForClientHost({ environmentId, profileId, pairingRevision })
      .catch(() => false),
    clearServer().catch(() => false)
  ])
  if (clientCleared === 'not-applicable') {
    return serverCleared
  }
  if (clientCleared === true) {
    return serverCleared || 'desktop-only'
  }
  return serverCleared && 'server-only'
}
