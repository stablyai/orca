import { randomUUID } from 'node:crypto'
import {
  MAX_SERVER_ADDRESSES,
  PAIRED_ADDRESS_ID,
  parseServerAddress,
  serverAddressHost,
  type RuntimeEnvironmentAddressChange,
  type RuntimeEnvironmentAddressFailure
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import { sameHostKeyB64 } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { classifyRemotePairingHostname } from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { probeServerAddress } from './server-address-probe'
import {
  onlyPairedAddress,
  readServerAddresses,
  type SavedServerAddresses
} from './server-address-store'

type AddressKind = 'local' | 'tailnet' | 'public'

/** Where a new address goes among the others: the most direct way in comes first. */
const KIND_ORDER: readonly AddressKind[] = ['local', 'tailnet', 'public']

function addressKind(endpoint: string): AddressKind {
  const hostname = new URL(endpoint).hostname.replace(/\.$/, '')
  switch (classifyRemotePairingHostname(hostname)) {
    case 'tailscale':
    case 'vpn':
      return 'tailnet'
    case 'public':
      return hostname.endsWith('.ts.net')
        ? 'tailnet'
        : hostname.endsWith('.local')
          ? 'local'
          : 'public'
    case 'lan':
    case 'loopback':
    case 'custom':
      return 'local'
  }
}

function indexForKind(endpoints: readonly string[], endpoint: string): number {
  const rank = KIND_ORDER.indexOf(addressKind(endpoint))
  const index = endpoints.findIndex((other) => KIND_ORDER.indexOf(addressKind(other)) > rank)
  return index === -1 ? endpoints.length : index
}

/**
 * The list once a saved server is paired again at `endpoint`: that address joins the ones it had,
 * in place of one of the same kind, such as a LAN address that changed.
 */
function addressesAfterPairing(
  saved: SavedServerAddresses,
  endpoint: string
): SavedServerAddresses {
  const { pairedEndpoint: previousEndpoint } = saved
  if (previousEndpoint === endpoint) {
    return saved
  }
  const previousId = randomUUID()
  const known = saved.addresses.map((address) =>
    address.endpoint === undefined
      ? { id: previousId, endpoint: previousEndpoint }
      : { id: address.id, endpoint: address.endpoint }
  )
  const pinnedId = saved.pinnedId === PAIRED_ADDRESS_ID ? previousId : saved.pinnedId
  const unpinned = known.filter(({ id }) => id !== pinnedId)
  const host = serverAddressHost(endpoint)
  const kind = addressKind(endpoint)
  const replaced =
    known.find((address) => serverAddressHost(address.endpoint) === host) ??
    known.find(({ id }) => id === previousId && addressKind(previousEndpoint) === kind) ??
    known.find((address) => addressKind(address.endpoint) === kind) ??
    (known.length < MAX_SERVER_ADDRESSES
      ? undefined
      : (unpinned.find(({ id }) => id === previousId) ?? unpinned.at(-1)))
  const paired: SavedServerAddresses['addresses'][number] = { id: PAIRED_ADDRESS_ID }
  if (replaced) {
    return {
      ...saved,
      pairedEndpoint: endpoint,
      addresses: known.map((address) => (address === replaced ? paired : address)),
      pinnedId: pinnedId === replaced.id ? PAIRED_ADDRESS_ID : pinnedId
    }
  }
  const index = indexForKind(
    known.map((address) => address.endpoint),
    endpoint
  )
  const addresses = [...known.slice(0, index), paired, ...known.slice(index)]
  return { ...saved, pairedEndpoint: endpoint, addresses, pinnedId }
}

/** The saved list, brought up to the server's present pairing. */
export function currentAddresses(
  environment: KnownRuntimeEnvironment,
  entry: SavedServerAddresses | undefined
): SavedServerAddresses {
  const { endpoint, hostPublicKeyB64 } = getPreferredPairedRuntimeConnection(environment)
  return entry && sameHostKeyB64(entry.hostPublicKeyB64, hostPublicKeyB64)
    ? addressesAfterPairing(entry, endpoint)
    : onlyPairedAddress(environment)
}

/** Throws when the saved list can't be read. */
export async function readCurrentAddresses(
  userDataPath: string,
  environment: KnownRuntimeEnvironment
): Promise<SavedServerAddresses> {
  const saved = await readServerAddresses(userDataPath)
  return currentAddresses(environment, saved.get(environment.id))
}

/** Why a new address can't be used; null once this very server has answered there. */
export async function newAddressFailure(
  connection: PairedRuntimeConnection,
  saved: SavedServerAddresses,
  address: string
): Promise<RuntimeEnvironmentAddressFailure | null> {
  const next = changedServerAddresses(connection, saved, { kind: 'add', address })
  const endpoint = parseServerAddress(address)
  if (typeof next === 'string' || !endpoint) {
    return typeof next === 'string' ? next : 'invalid'
  }
  try {
    await probeServerAddress(connection, endpoint)
    return null
  } catch (error) {
    return error instanceof RemoteRuntimeClientError && error.pairingStage === 'host-identity'
      ? 'different-server'
      : 'unreachable'
  }
}

/** The list after a change, or why it was refused. */
export function changedServerAddresses(
  connection: PairedRuntimeConnection,
  saved: SavedServerAddresses,
  change: RuntimeEnvironmentAddressChange
): SavedServerAddresses | RuntimeEnvironmentAddressFailure {
  const { addresses } = saved
  if (change.kind === 'pin') {
    const known = change.id === null || addresses.some(({ id }) => id === change.id)
    return known ? { ...saved, pinnedId: change.id } : 'invalid'
  }
  if (change.kind === 'add') {
    const endpoint = parseServerAddress(change.address)
    if (!endpoint) {
      return 'invalid'
    }
    if (addresses.length >= MAX_SERVER_ADDRESSES) {
      return 'too-many'
    }
    const endpoints = addresses.map((entry) => entry.endpoint ?? connection.endpoint)
    if (endpoints.map(serverAddressHost).includes(serverAddressHost(endpoint))) {
      return 'duplicate'
    }
    const added = { id: randomUUID(), endpoint }
    return { ...saved, addresses: addresses.toSpliced(indexForKind(endpoints, endpoint), 0, added) }
  }
  const index = addresses.findIndex(({ id }) => id === change.id)
  if (index === -1 || (change.kind === 'remove' && change.id === PAIRED_ADDRESS_ID)) {
    return 'invalid'
  }
  const rest = addresses.filter(({ id }) => id !== change.id)
  if (change.kind === 'remove') {
    return {
      ...saved,
      addresses: rest,
      pinnedId: saved.pinnedId === change.id ? null : saved.pinnedId
    }
  }
  const to = Math.min(Math.max(index + change.by, 0), rest.length)
  return { ...saved, addresses: rest.toSpliced(to, 0, addresses[index]) }
}
