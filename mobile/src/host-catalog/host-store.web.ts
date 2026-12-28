import { readPageHostProfile } from '../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import type { MobileRelayEndpoint } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { askApp, readAppSettings } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { BridgeAppComputer } from '../mobile-web-shell/bridge/app-page/bridge-app-page'
import type { HostCatalogEntry, HostProfile } from './host-profile'

// Screens read an empty credential as "not paired". A page never gets one: its shell holds it and answers RPC.
const HELD_BY_THE_APP = 'held-by-the-app'

// `relay` only words a row ("same Wi-Fi only"); the address stays in the app.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows only test that it is there.
const RELAY_KNOWN: MobileRelayEndpoint = Object.freeze({} as MobileRelayEndpoint)

function appComputerEntry(computer: BridgeAppComputer): HostCatalogEntry {
  const { credentialStatus, hasRelay, pairedPeerFingerprint: _fingerprint, ...host } = computer
  const profile: HostProfile = {
    ...host,
    deviceToken: HELD_BY_THE_APP,
    publicKeyB64: HELD_BY_THE_APP,
    ...(hasRelay ? { relay: RELAY_KNOWN } : {})
  }
  const { deviceToken: _held, ...entry } = profile
  return { ...entry, credentialStatus, profile: credentialStatus === 'ready' ? profile : null }
}

/** An app page's paired computers; null on a computer's page. Rejects while the app could not read them. */
function appCatalog(): HostCatalogEntry[] | null {
  const computers = readPageComputers()
  if (computers === null) {
    return null
  }
  const listed = computers.facts().computers
  if (listed === null) {
    throw new Error('the paired computers have not been read')
  }
  return listed.map(appComputerEntry)
}

// A computer's page gets no device credential or public key; RPC uses the shell’s paired client.
function pageHosts(): HostProfile[] {
  const host = readPageHostProfile()
  return host === null ? [] : [{ ...host, deviceToken: '', publicKeyB64: '' }]
}

export const loadHosts = async (): Promise<HostProfile[]> =>
  appCatalog()?.flatMap(({ profile }) => (profile ? [profile] : [])) ?? pageHosts()

export function peekHosts(): HostProfile[] | null {
  const computers = readPageComputers()
  return computers !== null && computers.facts().computers === null
    ? null
    : (appCatalog()?.flatMap(({ profile }) => (profile ? [profile] : [])) ?? pageHosts())
}

export function peekHostCatalog(): HostCatalogEntry[] | null {
  const computers = readPageComputers()
  return computers === null || computers.facts().computers === null ? null : appCatalog()
}

/** The app retries; done means nothing is left to clear. */
export async function retryPendingHostCredentialCleanup(): Promise<{
  remainingIds: string[]
  storageUnreadable: boolean
}> {
  const cleared = await askApp({ action: 'retry-credential-cleanup' })
  const held = readAppSettings()?.credentialCleanup
  return cleared
    ? { remainingIds: [], storageUnreadable: false }
    : { remainingIds: held?.ids ?? [], storageUnreadable: held?.storageUnreadable ?? true }
}

export const loadHostCatalog = async (): Promise<HostCatalogEntry[]> =>
  appCatalog() ??
  pageHosts().map((profile) => ({ ...profile, credentialStatus: 'ready' as const, profile }))

// Pairing belongs to the native shell.
export const savePairedHost = (_host: HostProfile): Promise<void> => Promise.resolve()

/** Relay routing belongs to the native endpoint lifecycle, which the page does not run. */
export const setRelayRouting = (_hostId: string, _relay: MobileRelayEndpoint): Promise<void> =>
  Promise.resolve()

export const removeHost = (_hostId: string): Promise<void> => Promise.resolve()

export function updateHostNameAndEndpoint(
  _hostId: string,
  _updates: { personalName?: string | null; endpoint?: string }
): Promise<void> {
  return Promise.resolve()
}
