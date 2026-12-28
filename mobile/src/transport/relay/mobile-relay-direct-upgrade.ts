import { randomSecureBytes } from '../../platform/random-secure-bytes'
import type {
  DeviceCredentialInstalled,
  MobileRelayEndpoint,
  PairingGetEndpointsResult
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { RelayRoutingHostRemovedError, setRelayRouting } from '../../host-catalog/host-store'
import {
  MobileRelayCredentialBundleSchema,
  deleteMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle,
  type MobileRelayCredentialBundle
} from '../../host-credentials/mobile-relay-credential-bundle'
import {
  createMobileRelayDirectUpgradeJournal,
  deleteMobileRelayDirectUpgradeJournal,
  readMobileRelayDirectUpgradeJournal,
  writeMobileRelayDirectUpgradeJournal,
  type MobileRelayDirectUpgradeJournal
} from './mobile-relay-direct-upgrade-journal'
import {
  relayCredentialProvision,
  relayPairingEndpointsRead
} from '../../pairing/mobile-relay-pairing-operations'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { HostProfile } from '../../host-catalog/host-profile'
import { isPairingRelayRpcUnavailable } from '../../pairing/pairing-relay-rpc-unavailable'

export type MobileRelayDirectUpgradeResult = {
  relay: MobileRelayEndpoint
  bundle: MobileRelayCredentialBundle
}

type Dependencies = {
  readJournal: typeof readMobileRelayDirectUpgradeJournal
  writeJournal: typeof writeMobileRelayDirectUpgradeJournal
  clearJournal: typeof deleteMobileRelayDirectUpgradeJournal
  writeBundle: typeof writeMobileRelayCredentialBundle
  setRelayRouting: typeof setRelayRouting
  deleteBundle: typeof deleteMobileRelayCredentialBundle
  randomBytes: (length: number) => Uint8Array
}

export async function upgradeDirectMobileRelay(args: {
  client: RpcClient
  host: HostProfile
  dependencies?: Partial<Dependencies>
}): Promise<MobileRelayDirectUpgradeResult | null> {
  if (args.host.relay) {
    return null
  }
  const dependencies: Dependencies = {
    readJournal: readMobileRelayDirectUpgradeJournal,
    writeJournal: writeMobileRelayDirectUpgradeJournal,
    clearJournal: deleteMobileRelayDirectUpgradeJournal,
    writeBundle: writeMobileRelayCredentialBundle,
    setRelayRouting,
    deleteBundle: deleteMobileRelayCredentialBundle,
    randomBytes: randomSecureBytes,
    ...args.dependencies
  }
  let journal = await dependencies.readJournal(args.host.id)
  const initial = await getEndpoints(args.client, journal?.reqId)
  if (initial === 'relay-pairing-unavailable') {
    if (journal) {
      await dependencies.clearJournal(args.host.id)
    }
    return null
  }
  if (journal && initial.installStatus?.state === 'committed') {
    return publishCommitted(args.host, journal, initial, dependencies)
  }
  if (!initial.relay) {
    return null
  }
  if (!journal) {
    journal = createMobileRelayDirectUpgradeJournal(args.host.id, dependencies.randomBytes)
    // Why: the stable reqId and pending secret must survive a lost install response.
    await dependencies.writeJournal(journal)
  }

  const provisionReply = await relayCredentialProvision.request(args.client, {
    reqId: journal.reqId,
    newResumeTokenHash: journal.pendingResumeTokenHash
  })
  if (isPairingRelayRpcUnavailable(provisionReply)) {
    await dependencies.clearJournal(args.host.id)
    return null
  }
  const installed = relayCredentialProvision.interpret(provisionReply)
  assertDirectInstall(journal, installed)
  const reconciled = await getEndpoints(args.client, journal.reqId)
  if (reconciled === 'relay-pairing-unavailable') {
    throw new Error('relay endpoint reconciliation became unavailable')
  }
  assertCommitted(reconciled, installed)
  return publishCommitted(args.host, journal, reconciled, dependencies)
}

async function publishCommitted(
  host: HostProfile,
  journal: MobileRelayDirectUpgradeJournal,
  endpoints: PairingGetEndpointsResult,
  dependencies: Dependencies
): Promise<MobileRelayDirectUpgradeResult> {
  if (endpoints.installStatus?.state !== 'committed' || !endpoints.relay) {
    throw new Error('direct pairing upgrade was not authoritatively committed')
  }
  const installed = endpoints.installStatus.result
  assertDirectInstall(journal, installed)
  const bundle = MobileRelayCredentialBundleSchema.parse({
    v: 1,
    hostId: host.id,
    deviceToken: host.deviceToken,
    current: {
      token: journal.pendingResumeToken,
      hash: journal.pendingResumeTokenHash,
      version: installed.currentVersion,
      expiresAt: installed.resumeExpiresAt
    }
  })
  // Why: the overlay must never advertise relay without its matching credential.
  await dependencies.writeBundle(bundle)
  try {
    await dependencies.setRelayRouting(host.id, endpoints.relay)
  } catch (error) {
    if (error instanceof RelayRoutingHostRemovedError) {
      await dependencies.deleteBundle(host.id)
      await dependencies.clearJournal(host.id)
    }
    throw error
  }
  await dependencies.clearJournal(host.id)
  return { relay: endpoints.relay, bundle }
}

async function getEndpoints(
  client: RpcClient,
  installReqId?: string
): Promise<PairingGetEndpointsResult | 'relay-pairing-unavailable'> {
  const reply = await relayPairingEndpointsRead.request(
    client,
    installReqId ? { installReqId } : {}
  )
  if (isPairingRelayRpcUnavailable(reply)) {
    return 'relay-pairing-unavailable'
  }
  return relayPairingEndpointsRead.interpret(reply)
}

function assertDirectInstall(
  journal: MobileRelayDirectUpgradeJournal,
  installed: DeviceCredentialInstalled
): void {
  if (installed.reqId !== journal.reqId || installed.authorizationMode !== 'authenticated-direct') {
    throw new Error('relay credential install does not match direct upgrade journal')
  }
}

function assertCommitted(
  endpoints: PairingGetEndpointsResult,
  installed: DeviceCredentialInstalled
): void {
  if (
    endpoints.installStatus?.state !== 'committed' ||
    JSON.stringify(endpoints.installStatus.result) !== JSON.stringify(installed)
  ) {
    throw new Error('relay credential install was not authoritatively reconciled')
  }
}
