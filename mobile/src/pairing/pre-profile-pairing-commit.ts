import { normalizeMachineName } from '#shared/remote-runtime/host-metadata/machine-name'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type {
  DeviceCredentialInstalled,
  MobileRelayEndpoint
} from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import type { savePairedHost } from '../host-catalog/host-store'
import type { activateHostDeviceKey } from '../host-credentials/host-device-key-store'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'
import type { MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import type { PairingCandidateClient } from './mobile-relay-physical-client'
import type { exchangePairingTicket } from './pairing-ticket-exchange'
import { adoptExchangedToken } from './pairing-ticket-exchange'
import {
  commitPairedHostWithDeviceKey,
  finalizeMobilePairingCredential,
  type registerFreshMobileDeviceKey
} from './mobile-device-key-registration'
import { directHost, relayHost } from './pairing-relay-host'
import {
  promotePairingJournalCredential,
  type writeMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import type {
  clearMobileRelayPairingJournal,
  saveMobileRelayPairingJournal
} from './mobile-relay-pairing-journal-store'
import type { PairingRelayLogger } from '../diagnostics/connection/pairing-relay-log'
import type { recordHostDescriptorFromStatus } from '../host-descriptors/host-descriptor-recorder'
import { noteHostEndpointReplaced } from '../host-descriptors/direct-pairing-installations'

type PairingCommitDependencies = {
  platform: string
  registerDeviceKey: typeof registerFreshMobileDeviceKey
  exchangeTicket: typeof exchangePairingTicket
  activateDeviceKey: typeof activateHostDeviceKey
  savePairedHost: typeof savePairedHost
  saveJournal: typeof saveMobileRelayPairingJournal
  clearJournal: typeof clearMobileRelayPairingJournal
  writeCredentialBundle: typeof writeMobileRelayCredentialBundle
  recordDescriptorFromStatus: typeof recordHostDescriptorFromStatus
}

export function assertPairingActive(isDisposed: () => boolean): void {
  if (isDisposed()) {
    throw new Error('mobile pairing cancelled')
  }
}

function recordWinnerDescriptor(
  recordDescriptorFromStatusFn: typeof recordHostDescriptorFromStatus,
  hostId: string,
  status: HostStatusReply | null
): void {
  if (!status) {
    noteHostEndpointReplaced(hostId)
    return
  }
  try {
    // Re-pairing may reuse this host id for a different live clone (shared key); do not mark prior runtime stale.
    recordDescriptorFromStatusFn(hostId, status, { endpointReplacement: true })
  } catch {
    // Best-effort bookkeeping; the host is already saved.
  }
}

/** With the name the computer gives itself, so a list read before its descriptor is stored never says "Host 1". */
export function named<T extends Pick<HostProfile, 'name'>>(
  host: T,
  status: HostStatusReply | null
): T & Pick<HostProfile, 'lastKnownMachineName'> {
  const machineName = normalizeMachineName(status?.machineName)
  return machineName ? { ...host, name: machineName, lastKnownMachineName: machineName } : host
}

export async function commitDirectPairingResult(args: {
  offer: PairingOffer
  hostId: string
  hostName: string
  openedBy?: string
  now: number
  client: PairingCandidateClient
  status: HostStatusReply | null
  journalId?: string
  log: PairingRelayLogger
  isDisposed: () => boolean
  dependencies: PairingCommitDependencies
}): Promise<{ hostId: string }> {
  const { deviceToken, registeredKey } = await finalizeMobilePairingCredential({
    platform: args.dependencies.platform,
    client: args.client,
    capabilities: args.status?.capabilities,
    ticket: args.offer.deviceToken,
    log: args.log,
    registerDeviceKey: args.dependencies.registerDeviceKey,
    exchangeTicket: () =>
      args.dependencies.exchangeTicket({
        client: args.client,
        status: args.status,
        ticket: args.offer.deviceToken,
        log: args.log
      })
  })
  assertPairingActive(args.isDisposed)
  await commitPairedHostWithDeviceKey({
    host: {
      ...named(
        directHost(args.offer, args.hostId, args.hostName, args.now, args.openedBy),
        args.status
      ),
      deviceToken
    },
    registeredKey,
    activateDeviceKey: args.dependencies.activateDeviceKey,
    savePairedHost: args.dependencies.savePairedHost
  })
  if (args.journalId) {
    await args.dependencies.clearJournal(args.journalId)
  }
  recordWinnerDescriptor(args.dependencies.recordDescriptorFromStatus, args.hostId, args.status)
  return { hostId: args.hostId }
}

export async function commitRelayPairingResult(args: {
  offer: PairingOffer
  hostId: string
  journal: MobileRelayPairingJournal
  installed: DeviceCredentialInstalled
  relay: MobileRelayEndpoint
  client: PairingCandidateClient
  status: HostStatusReply | null
  log: PairingRelayLogger
  isDisposed: () => boolean
  dependencies: PairingCommitDependencies
}): Promise<{ hostId: string }> {
  const { deviceToken, registeredKey } = await finalizeMobilePairingCredential({
    platform: args.dependencies.platform,
    client: args.client,
    capabilities: args.status?.capabilities,
    ticket: args.offer.deviceToken,
    log: args.log,
    registerDeviceKey: args.dependencies.registerDeviceKey,
    exchangeTicket: () =>
      args.dependencies.exchangeTicket({
        client: args.client,
        status: args.status,
        ticket: args.offer.deviceToken,
        log: args.log
      })
  })
  const updatedJournal = await adoptExchangedToken(
    args.journal,
    deviceToken,
    args.dependencies.saveJournal
  )
  assertPairingActive(args.isDisposed)
  await args.dependencies.writeCredentialBundle(
    promotePairingJournalCredential({ journal: updatedJournal, installed: args.installed })
  )
  await commitPairedHostWithDeviceKey({
    host: relayHost(updatedJournal, args.relay),
    registeredKey,
    activateDeviceKey: args.dependencies.activateDeviceKey,
    savePairedHost: args.dependencies.savePairedHost
  })
  await args.dependencies.clearJournal(updatedJournal.metadata.journalId)
  recordWinnerDescriptor(args.dependencies.recordDescriptorFromStatus, args.hostId, args.status)
  return { hostId: args.hostId }
}
