import type {
  ComputersAnswer,
  ListedComputer
} from '#shared/connectors/connector-computer-contract'
import { isLeftover } from '../../host-catalog/host-metadata-store'
import { isConfirmed, type ComputerKeys } from './computer-keys'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../../host-catalog/host-catalog-selection'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { HOME_AUTO_CONNECT_LIMIT } from '../../transport/hosts/home-host-auto-connect'

const UNUSED_AFTER_MS = 30 * 24 * 60 * 60_000
const MINUTE_MS = 60_000

/** The account's computers as this sign-in last read them. */
export type AccountList = {
  /** To show and open: one per key, used in the last 30 days, their times on the phone's clock. */
  computers: readonly ListedComputer[]
  /** Every computer of the account, also those this phone can't show. */
  keys: readonly string[]
  /** Of `keys`, those not used for 30 days. */
  unused: readonly string[]
  /** False when there is one more, whose key can't be read. */
  complete: boolean
  /** A complete list was read once, so any computer that is not in `keys` has left the account. */
  settled: boolean
}

const compare = <T extends number | string>(a: T, b: T) => (a === b ? 0 : a < b ? -1 : 1)

/** False for rows of which none can be read, which never means that there are none. */
export function isReadable({ computers, unreadableKeys, complete }: ComputersAnswer): boolean {
  return computers.length > 0 || (complete && unreadableKeys.length === 0)
}

/** Ages by the service's clock, as the phone's can be wrong. */
export function readAccountList(
  answer: ComputersAnswer,
  before: AccountList | null,
  phoneNow = Date.now()
): AccountList {
  const { serverNow, computers, unreadableKeys } = answer
  const complete = answer.complete && isReadable(answer)
  // Whole minutes, or every answer would be a new list.
  const ahead = Math.round((phoneNow - serverNow) / MINUTE_MS) * MINUTE_MS
  const lastActive = (one: ListedComputer) =>
    one.online ? Infinity : (one.lastActiveAt ?? serverNow)
  const used = new Map(
    computers
      .filter((one) => serverNow - lastActive(one) < UNUSED_AFTER_MS)
      // Of two with the same key, the one used last stays, and always the same one of two used at once.
      // Hermes has no toSorted; the filter made a new array.
      .sort((a, b) => compare(lastActive(a), lastActive(b)) || compare(a.computerId, b.computerId))
      .map(({ lastActiveAt, ...one }) => [
        one.publicKey,
        lastActiveAt === undefined ? one : { ...one, lastActiveAt: lastActiveAt + ahead }
      ])
  )
  const read = new Set(computers.map((one) => one.publicKey))
  // One that seems gone may be the one whose key can't be read.
  const kept = complete ? [] : (before?.keys ?? [])
  const listed = new Set([...read, ...unreadableKeys])
  const keys = [...new Set([...listed, ...kept])]
  const unread = before?.computers.filter(
    ({ publicKey }) => !read.has(publicKey) && keys.includes(publicKey)
  )
  return {
    computers: [...used.values(), ...(unread ?? [])],
    keys,
    unused: keys.filter((key) =>
      listed.has(key) ? read.has(key) && !used.has(key) : before?.unused.includes(key)
    ),
    complete,
    settled: complete || before?.settled === true
  }
}

/** A computer as Home lists it. `unopened`: on the account, and not one of the phone's hosts yet. */
export type HomeComputer = HostCatalogEntry & { unopened?: ListedComputer }

type Known = Pick<HostCatalogEntry, 'openedBy' | 'publicKeyB64' | 'keptByAccount'>
type Read = { list: AccountList | null }
/** `known`: what the sign-in service last said for this sign-in. */
type Checked = Read & { known: ComputerKeys | null }

/** Not one that is known to be on the account, however it was paired, as it would stay listed. */
export function canRemove(
  { openedBy, publicKeyB64, keptByAccount }: Known,
  { list }: Read
): boolean {
  return !keptByAccount && openedBy === undefined && !list?.keys.includes(publicKeyB64)
}

/**
 * Of the phone's hosts, those a person sees. What the sign-in brought goes with it, or once the
 * computer left the account or was not used for 30 days; one paired by code always stays.
 */
export function shownHosts<T extends Known>(
  stored: T[],
  { list }: Read,
  signInKey: string | null | undefined
): T[] {
  if (!stored.some((host) => host.openedBy)) {
    return stored
  }
  // Only hidden: it is back as it was once it is listed again.
  const isGone = ({ publicKeyB64: key }: Known) =>
    list !== null && (list.unused.includes(key) || (list.settled && !list.keys.includes(key)))
  return stored.filter(
    (host) => !host.openedBy || (!isLeftover(host, stored, signInKey) && !isGone(host))
  )
}

/** The phone's hosts and the account's other computers, of which the sign-in service must know the key. */
export function withAccountComputers(
  stored: HostCatalogEntry[],
  { list, known }: Checked,
  signInKey: string | null | undefined
): HomeComputer[] {
  const hosts = shownHosts(stored, { list }, signInKey)
  if (!list?.computers.length) {
    return hosts
  }
  const own = new Set(hosts.map((host) => host.publicKeyB64))
  const others = list.computers.filter(
    ({ publicKey }) => !own.has(publicKey) && isConfirmed(known, publicKey)
  )
  return [...hosts, ...others.map(unopenedComputer)]
}

type Shown = readonly Pick<HostCatalogEntry, 'publicKeyB64'>[]

/**
 * The computer the phone connects to next by itself: one that is on, until the phone has as many as
 * Home keeps connected. One the account lists as off leaves its place to another, as on Home.
 */
export function nextToConnect(
  stored: HostCatalogEntry[],
  read: Checked,
  signInKey: string | null | undefined,
  skip: ReadonlySet<string>
): ListedComputer | undefined {
  const all = withAccountComputers(stored, read, signInKey)
  const off = new Set(read.list?.computers.flatMap((one) => (one.online ? [] : one.publicKey)))
  const kept = selectConnectableHostProfiles(all).filter(
    (host) => !host.userDisconnected && !off.has(host.publicKeyB64)
  )
  return kept.length >= HOME_AUTO_CONNECT_LIMIT
    ? undefined
    : sortHostsByLastConnected(all).find(
        ({ unopened }) => unopened?.online && !unopened.unavailable && !skip.has(unopened.publicKey)
      )?.unopened
}

/** The list has one that is not among `shown`, as the sign-in service did not confirm its key. */
export function isOneHeldBack(shown: Shown, { list, known }: Checked): boolean {
  const own = new Set(shown.map((host) => host.publicKeyB64))
  return !!list?.computers.some(
    ({ publicKey }) => !own.has(publicKey) && !isConfirmed(known, publicKey)
  )
}

/** That one runs an Orca too old to be listed. Both services have to say so. */
export function needsUpdate(shown: Shown, read: Checked): boolean {
  return read.known?.olderComputers === true && isOneHeldBack(shown, read)
}

function unopenedComputer(computer: ListedComputer): HomeComputer {
  const { name, publicKey, lastActiveAt = Date.now() } = computer
  return {
    id: `account:${publicKey}`,
    name,
    lastKnownMachineName: name,
    endpoint: '',
    publicKeyB64: publicKey,
    lastConnected: lastActiveAt,
    credentialStatus: 'ready',
    profile: null,
    unopened: computer
  }
}
