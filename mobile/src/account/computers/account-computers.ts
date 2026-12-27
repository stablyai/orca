import type { ListedComputer } from '../../../../src/shared/connector-computer-contract'
import { isLeftover } from '../../host-catalog/host-metadata-store'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import type { PhoneComputersState } from './phone-computers'

const UNUSED_AFTER_MS = 30 * 24 * 60 * 60_000

/** A computer as Home lists it. `unopened`: on the account, and not one of the phone's hosts yet. */
export type HomeComputer = HostCatalogEntry & { unopened?: ListedComputer }

type Known = Pick<HostCatalogEntry, 'openedBy' | 'publicKeyB64'>

/** On the account, however it was paired: it stays listed, so there is nothing to remove. */
export function isAccountComputer(
  { openedBy, publicKeyB64 }: Known,
  { computers }: PhoneComputersState
): boolean {
  return openedBy !== undefined || computers.some((one) => one.publicKey === publicKeyB64)
}

/**
 * The phone's hosts and the account's other computers. What the sign-in brought goes with it, or once
 * the computer left the account or was not used for 30 days; one paired by code always stays.
 */
export function withAccountComputers(
  stored: HostCatalogEntry[],
  { computers, list }: PhoneComputersState,
  signInKey: string | null | undefined,
  now = Date.now()
): HomeComputer[] {
  if (computers.length === 0 && !stored.some((host) => host.openedBy)) {
    return stored
  }
  const used = new Map(
    computers
      .filter(
        ({ lastActiveAt }) => lastActiveAt === undefined || now - lastActiveAt < UNUSED_AFTER_MS
      )
      // The newest comes first, and is the one to keep of two with the same key.
      .toReversed()
      .map((one) => [one.publicKey, one])
  )
  const hosts = stored.filter(
    (host) =>
      !host.openedBy ||
      (!isLeftover(host, stored, signInKey) &&
        ((list !== 'listed' && computers.length === 0) || used.has(host.publicKeyB64)))
  )
  const known = new Set(hosts.map((host) => host.publicKeyB64))
  return [
    ...hosts,
    ...[...used.values()]
      .filter((one) => !known.has(one.publicKey))
      .map((one) => unopenedComputer(one, now))
  ]
}

function unopenedComputer(computer: ListedComputer, now: number): HomeComputer {
  const { computerId, name, publicKey, lastActiveAt = now } = computer
  return {
    id: `account:${computerId}`,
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
