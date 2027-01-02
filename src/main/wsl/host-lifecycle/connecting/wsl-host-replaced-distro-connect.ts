/**
 * The user's Connect (or Move to host) on a local WSL host whose distro the registry shows
 * replaced. The saved pairing is tried first, so a restored backup keeps its grant; an unpinned
 * host then searches its accounts (#49180); only after both refuse, and only when no SSH host
 * shares the distro's server (Add's check), does the new server pair from its startup offer. Every attempt must verify the server's identity: nothing,
 * neither key nor GUID, is saved on an unanswered check.
 */
import {
  findWslHostDeployment,
  setWslHostDistroId
} from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { wslHostAddRefusalText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { OrcadManagedPairingRepairFailedError } from '../../../managed-server/lifecycle/orcad-managed-pairing-repair-failure'
import { readWslDistroRegistrations } from '../../discovery/wsl-distro-registry-id'
import { WslHostAccountChangedError } from '../../orcad/wsl-orcad-account-facts'
import type { WslOrcadConnectIntent } from '../../orcad/connection/wsl-orcad-connection-status'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import { connectAsPairedWslAccount, findPairedWslAccount } from './wsl-host-account-migration'
import { saveWslHostConnection } from './wsl-host-connection-record'
import { wslHostSshManagedRefusal } from '../add-and-remove/wsl-host-ssh-orcad-conflict'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'

/** The registry's GUID when it differs from the recorded one; unknown either way is no change. */
export async function replacedWslDistroGuid(
  deps: Pick<WslHostServiceDependencies, 'readDistroId'>,
  record: WslHostDeploymentRecord
): Promise<string | null> {
  if (!record.distroId) {
    return null
  }
  const read = deps.readDistroId ?? readRegisteredGuid
  const current = await read(record.distro).catch(() => null)
  return current && current !== record.distroId ? current : null
}

/**
 * The distro's registered GUID, uncached: a replacement made a moment ago must show. Through the
 * registrations read (already shared with startup code), so the light worker chunk gains no export.
 */
async function readRegisteredGuid(distro: string): Promise<string | null> {
  const wanted = distro.trim().toLowerCase()
  const matches = (await readWslDistroRegistrations())?.filter(
    (registration) => registration.distro.toLowerCase() === wanted
  )
  return matches?.length === 1 ? matches[0].id : null
}

/** The old distro's pairing failed against the server now there: another key, account or grant. */
function refusedOldPairing(error: unknown): boolean {
  return (
    error instanceof WslHostAccountChangedError ||
    error instanceof OrcadManagedIdentityError ||
    error instanceof OrcadManagedPairingRejectedError ||
    error instanceof OrcadManagedPairingRepairFailedError
  )
}

export async function connectReplacedWslDistro(
  port: {
    deps: Pick<WslHostServiceDependencies, 'userDataPath' | 'pairingChanged'>
    connector: Pick<WslHostConnector, 'get' | 'forgetPairingFailures' | 'readOrcadPublicKey'>
  },
  record: WslHostDeploymentRecord,
  replacedGuid: string,
  connect: (signal?: AbortSignal, more?: WslOrcadConnectIntent) => Promise<WslOrcadConnection>
): Promise<void> {
  const { environmentId } = record
  const userDataPath = port.deps.userDataPath()
  const verified = (signal?: AbortSignal, more: WslOrcadConnectIntent = {}) =>
    connect(signal, { ...more, requireVerifiedIdentity: true })
  try {
    await verified()
  } catch (error) {
    if (!refusedOldPairing(error)) {
      throw error
    }
    const mismatch =
      error instanceof WslHostAccountChangedError || error instanceof OrcadManagedIdentityError
    const found =
      mismatch && !record.linuxUser ? await findPairedWslAccount(userDataPath, record) : null
    // As an Add would: a server another Orca reaches over SSH is never taken over as a WSL host.
    const sharing = found
      ? null
      : await wslHostSshManagedRefusal(record.distro, userDataPath, (distro) =>
          port.connector.readOrcadPublicKey(distro)
        )
    if (sharing) {
      // The SSH text's steps are for an Add; this host is already added.
      throw new Error(
        sharing.sharedServer
          ? wslHostAddRefusalText('serverSavedHere', sharing.errorParams).text
          : sharing.message
      )
    }
    port.connector.forgetPairingFailures?.(environmentId)
    await (found
      ? connectAsPairedWslAccount(userDataPath, record, found, (signal) => verified(signal))
      : verified(undefined, { freshPairing: true }))
  }
  // Saved only after a verified connect, and before the GUID: a crash between them retries.
  await saveWslHostConnection(port.deps, record, port.connector)
  // The save logs and swallows its failure; the GUID moves only once the key is proven stored.
  const key = parsePairingCode(port.connector.get(record.distro)?.pairingOffer ?? '')?.publicKeyB64
  const saved = await findWslHostDeployment(userDataPath, environmentId)
  if (!key || saved?.pairingPublicKeyB64 !== key) {
    throw new Error(
      `Orca connected to ${record.distro} but couldn't save its pairing, so nothing was changed. ` +
        'Try again.'
    )
  }
  await setWslHostDistroId(userDataPath, environmentId, replacedGuid)
}
