import { readPageHostProfile } from '../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import type { MobileRelayEndpoint } from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import * as z from 'zod'
import { askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import {
  BridgeAppComputerSchema,
  type BridgeAppComputer
} from '../mobile-web-shell/bridge/app-page/bridge-app-page'
import { salvagingArray } from '#shared/validation/zod-salvage'
import type { HostCatalogEntry, HostCatalogRead, HostProfile } from './host-profile'

// Screens read an empty credential as "not paired". A page never gets one: its shell holds it and answers RPC.
const HELD_BY_THE_APP = 'held-by-the-app'

// Past this a screen says the computers could not be read, and offers to try again.
const FIRST_READ_MS = 10_000

// `relay` only words a row ("same Wi-Fi only"); the address stays in the app.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows only test that it is there.
const RELAY_KNOWN: MobileRelayEndpoint = Object.freeze({} as MobileRelayEndpoint)

function appComputerEntry(computer: BridgeAppComputer): HostCatalogEntry {
  const {
    credentialStatus,
    hasRelay,
    pairedPeerFingerprint: _fingerprint,
    openedByAccount,
    removable,
    ...host
  } = computer
  const profile: HostProfile = {
    ...host,
    deviceToken: HELD_BY_THE_APP,
    publicKeyB64: HELD_BY_THE_APP,
    ...(hasRelay ? { relay: RELAY_KNOWN } : {}),
    ...(openedByAccount ? { openedByAccount: true } : {}),
    ...(removable ? {} : { keptByAccount: true })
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

/** The app may still be reading them when a page's first screen asks. */
function appCatalogRead(): Promise<void> {
  const computers = readPageComputers()
  if (computers === null || computers.facts().computers !== null) {
    return Promise.resolve()
  }
  // Its last read may have failed, and nothing else would make it try again.
  void askAppFor({ action: 'reread-computers' }, AbortSignal.timeout(FIRST_READ_MS)).catch(
    () => undefined
  )
  return new Promise((resolve) => {
    const settle = (): void => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const stop = computers.onFacts((facts) => facts.computers !== null && settle())
    const timer = setTimeout(settle, FIRST_READ_MS)
  })
}

// A computer's page gets no device credential or public key; RPC uses the shell’s paired client.
function pageHosts(): HostProfile[] {
  const host = readPageHostProfile()
  return host === null ? [] : [{ ...host, deviceToken: '', publicKeyB64: '' }]
}

export async function loadHosts(): Promise<HostProfile[]> {
  await appCatalogRead()
  return appCatalog()?.flatMap(({ profile }) => (profile ? [profile] : [])) ?? pageHosts()
}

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

const cleanupLeftSchema = z.object({
  remainingIds: z.array(z.string()),
  storageUnreadable: z.boolean()
})

/** The app retries, and says what is left. */
export async function retryPendingHostCredentialCleanup(): Promise<
  z.infer<typeof cleanupLeftSchema>
> {
  return cleanupLeftSchema.parse(await askAppFor({ action: 'retry-credential-cleanup' }))
}

export async function loadHostCatalog(): Promise<HostCatalogEntry[]> {
  return (await loadHostCatalogWithAuthority()).catalog
}

export async function loadHostCatalogWithAuthority(): Promise<HostCatalogRead> {
  await appCatalogRead()
  const catalog = appCatalog()
  if (catalog !== null) {
    const computers = readPageComputers()
    const facts = computers?.facts()
    const pairedHostIds = facts?.computersPairedHostIds
    return {
      catalog,
      authoritative: facts?.computersAuthoritative === true && pairedHostIds != null,
      pairedHostIds: pairedHostIds ?? []
    }
  }
  return {
    catalog: pageHosts().map((profile) => ({
      ...profile,
      credentialStatus: 'ready' as const,
      profile
    })),
    authoritative: false,
    pairedHostIds: []
  }
}

/** For a tap on Retry: the app's list keeps a computer it could not unlock until it reads them again. */
export async function rereadHostCatalogWithAuthority(): Promise<HostCatalogRead> {
  if (readPageComputers() === null) {
    return loadHostCatalogWithAuthority()
  }
  const read = await askAppFor({ action: 'reread-computers' }, AbortSignal.timeout(FIRST_READ_MS))
  const listed = salvagingArray(BridgeAppComputerSchema).safeParse(read).data
  if (listed === undefined) {
    throw new Error('the paired computers could not be read')
  }
  // The reread response precedes the app's authority-bearing facts update.
  return { catalog: listed.map(appComputerEntry), authoritative: false, pairedHostIds: [] }
}

export async function rereadHostCatalog(): Promise<HostCatalogEntry[]> {
  return (await rereadHostCatalogWithAuthority()).catalog
}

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
