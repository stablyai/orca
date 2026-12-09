/**
 * Registered distros for the renderer's bridge cards: only "is it registered, and which WSL
 * version". One reg.exe read shared across windows for a minute; never wsl.exe, so nothing boots.
 */
import type { WslBridgeDistroRegistration } from '../../../shared/wsl-move/wsl-bridge-distro-registration'
import {
  readWslDistroRegistrationsShared,
  type ReadWslDistroRegistrations
} from './wsl-distro-registration-check'
import { readWslDistroRegistrations } from './wsl-distro-registry-id'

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
    fresh ? 0 : WSL_BRIDGE_REGISTRATIONS_MAX_AGE_MS
  )
  return registrations?.map(({ distro, version }) => ({ name: distro, version })) ?? null
}
