import type {
  DeviceCredentialInstalled,
  MobileRelayEndpoint,
  PairingGetEndpointsResult
} from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import { isMigratedDeviceToken } from '../host-credentials/mobile-device-key'
import type {
  readMobileRelayCredentialBundle,
  MobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import type { loadHosts, savePairedHost } from '../host-catalog/host-store'
import type {
  updateMobileRelayPairingJournal,
  clearMobileRelayPairingJournal
} from './mobile-relay-pairing-journal-store'
import type { HostProfile } from '../host-catalog/host-profile'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'

export function directHost(
  offer: PairingOffer,
  hostId: string,
  name: string,
  lastConnected: number
): HostProfile {
  return {
    id: hostId,
    name,
    endpoint: offer.endpoint,
    deviceToken: offer.deviceToken,
    publicKeyB64: offer.publicKeyB64,
    lastConnected
  }
}

export function relayHost(
  journal: MobileRelayPairingJournal,
  relay: MobileRelayEndpoint
): HostProfile {
  const host = journal.metadata.host
  return { ...host, deviceToken: journal.secrets.deviceToken, relay }
}

export function assertCommittedInstall(
  status:
    | { state: 'not-found' }
    | { state: 'committed'; result: DeviceCredentialInstalled }
    | undefined,
  installed: DeviceCredentialInstalled
): void {
  if (
    !status ||
    status.state !== 'committed' ||
    JSON.stringify(status.result) !== JSON.stringify(installed)
  ) {
    throw new Error('relay credential install was not authoritatively reconciled')
  }
}

// A matching host and bundle can predate this scan, even after the desktop commits the new install.
export function journalHostSaver(
  journalId: string | undefined,
  dependencies: {
    savePairedHost: typeof savePairedHost
    updateJournal: typeof updateMobileRelayPairingJournal
    clearJournal: typeof clearMobileRelayPairingJournal
  }
): typeof savePairedHost {
  if (!journalId) {
    return dependencies.savePairedHost
  }
  const confirm = () =>
    dependencies.updateJournal(journalId, (metadata) => ({ ...metadata, published: true }))
  return (host, options) =>
    dependencies.savePairedHost(host, {
      ...options,
      confirmPublication: () =>
        confirm()
          .catch(confirm)
          .catch(() => dependencies.clearJournal(journalId))
    })
}

export type CommittedRelayPairing = { rotated: boolean; bundle: MobileRelayCredentialBundle | null }

export async function recoverySource(
  { metadata, secrets }: MobileRelayPairingJournal,
  dependencies: {
    readCredentialBundle: typeof readMobileRelayCredentialBundle
    loadHosts: typeof loadHosts
  },
  committed?: CommittedRelayPairing
): Promise<MobileRelayCredentialBundle | null | 'published' | 'abandoned' | 'deferred'> {
  const legacy = metadata.published === undefined
  if (metadata.published || (legacy && committed?.rotated)) {
    return 'published'
  }
  const read = () => dependencies.readCredentialBundle(metadata.host.id)
  const bundle = await read().catch(() => read().catch(() => undefined))
  if (bundle === null) {
    return null
  }
  // The desktop cannot receive a provision request until the winner is durable.
  const unstarted =
    !metadata.authorizationMode &&
    !metadata.winner &&
    bundle?.current.token !== secrets.pendingResumeToken
  // Require this install's credential and host before trusting a legacy save or a device-key login.
  const mayBePublished =
    (legacy || (bundle?.deviceToken && isMigratedDeviceToken(bundle.deviceToken))) &&
    (committed?.rotated ||
      !bundle ||
      bundle.current.hash === metadata.pendingResumeTokenHash ||
      bundle.grace?.hash === metadata.pendingResumeTokenHash)
  if (unstarted || mayBePublished) {
    const hosts = await dependencies.loadHosts().catch(() => dependencies.loadHosts())
    const host = hosts.find((candidate) => candidate.id === metadata.host.id)
    if (host?.relay?.relayHostId === metadata.relay.relayHostId) {
      if (unstarted) {
        return bundle ? 'abandoned' : 'deferred'
      }
      if (
        host.lastConnected >= metadata.host.lastConnected &&
        host.relay.assignmentEpoch >= metadata.relay.assignmentEpoch &&
        (host.deviceToken === secrets.deviceToken ||
          (isMigratedDeviceToken(host.deviceToken) &&
            (!bundle || host.deviceToken === bundle.deviceToken)))
      ) {
        return bundle ? 'published' : 'deferred'
      }
    }
  }
  // If a reconnect rotated the credential in flight, retry from that version instead of replacing it.
  if (
    committed &&
    bundle?.current.token !== secrets.pendingResumeToken &&
    committed.bundle?.current.token !== bundle?.current.token
  ) {
    return 'deferred'
  }
  return bundle ?? null
}

// The installed credential can still work as grace after a later rotation.
export function rotatedAfterPairing(
  journal: MobileRelayPairingJournal,
  bundle: MobileRelayCredentialBundle | null,
  credential: { kind: 'resume' | 'invite'; token: string },
  endpoints: PairingGetEndpointsResult
): boolean {
  if (endpoints.installStatus?.state !== 'committed') {
    return false
  }
  const installed = endpoints.installStatus.result.currentVersion
  return (
    (endpoints.resumeConfirmation?.currentVersion ?? 0) > installed ||
    (!!bundle &&
      bundle.current.version > installed &&
      (bundle.grace?.hash === journal.metadata.pendingResumeTokenHash ||
        (credential.kind === 'resume' && credential.token === bundle.current.token)))
  )
}

export function recoveryCredentials(
  journal: MobileRelayPairingJournal,
  bundle: MobileRelayCredentialBundle | null,
  now: number
): { kind: 'resume' | 'invite'; token: string }[] {
  const credentials: { kind: 'resume' | 'invite'; token: string }[] = [
    { kind: 'resume', token: journal.secrets.pendingResumeToken }
  ]
  if (bundle?.current.token && bundle.current.token !== journal.secrets.pendingResumeToken) {
    credentials.push({ kind: 'resume', token: bundle.current.token })
  }
  if (journal.metadata.relay.inviteExpiresAt > now) {
    credentials.push({ kind: 'invite', token: journal.secrets.inviteToken })
  }
  return credentials
}
