/**
 * Registered distros for the renderer's bridge cards: only "is it registered, and which WSL
 * version". One reg.exe read shared across windows for a minute; never wsl.exe, so nothing boots.
 */
import type { WslBridgeDistroRegistration } from '#shared/wsl-move/wsl-bridge-distro-registration'
import {
  readWslDistroRegistrationsShared,
  type ReadWslDistroRegistrations
} from './wsl-distro-registration-check'
import { readWslDistroRegistrations } from './wsl-distro-registry-id'
import { filterUserWslDistros } from './wsl-distro-list-output'

/** Window focus re-asks; within this, every window's ask reuses one read. */
export const WSL_BRIDGE_REGISTRATIONS_MAX_AGE_MS = 60_000

/** `fresh`: the user's Check again, which reads now; null when the registry can't be read. */
export async function readWslBridgeDistroRegistrations(
  { fresh = false }: { fresh?: boolean } = {},
  now: () => number = Date.now,
  read: ReadWslDistroRegistrations = readWslDistroRegistrations
): Promise<WslBridgeDistroRegistration[] | null> {
  const registrations = await readWslDistroRegistrationsShared(
    now,
    read,
    fresh ? 0 : WSL_BRIDGE_REGISTRATIONS_MAX_AGE_MS,
    // A failed read would leave the cards unknown for a minute; the next focus asks again instead.
    { retryFailed: true }
  )
  if (!registrations) {
    return null
  }
  // Docker Desktop's distros can't be hosts (the add path refuses them), so they get no card.
  const userDistros = new Set(filterUserWslDistros(registrations.map(({ distro }) => distro)))
  const listed = registrations
    .filter(({ distro }) => userDistros.has(distro))
    .map(({ distro, version }): WslBridgeDistroRegistration => ({ name: distro, version }))
  // Alone it would turn an empty list, read as unknown, into one that lists distros.
  return registrations.hasUnnamed && listed.length > 0
    ? [...listed, { name: '', version: null }]
    : listed
}
