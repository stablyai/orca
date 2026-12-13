// Whether this account sees Orca Cloud bots (DESIGN 9): `create` (`cloud.bots`) offers Orca Cloud
// under New bot; `read` (`cloud.bots.read` only) keeps existing cloud bots and their history open.
// UI only: the connector enforces both on every request.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { orcaCloudEnabledFor } from '@/hooks/useOrcaCloudEnabled'
import { isActiveTeamAdmin } from '@/lib/orca-cloud/active-team-role'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'

export const CLOUD_BOTS_CAPABILITY = 'cloud.bots'
export const CLOUD_BOTS_READ_CAPABILITY = 'cloud.bots.read'

export type CloudBotsAccess = 'create' | 'read' | 'off'

export function cloudBotsAccessFor(auth: OrcaProfileAuthStatus | null): CloudBotsAccess {
  if (!orcaCloudEnabledFor(auth) || auth?.state !== 'connected') {
    return 'off'
  }
  const flags = auth.capabilities?.flags ?? {}
  if (flags[CLOUD_BOTS_CAPABILITY] === true) {
    return 'create'
  }
  return flags[CLOUD_BOTS_READ_CAPABILITY] === true ? 'read' : 'off'
}

/**
 * Why New bot shows Orca Cloud but can't place a bot there yet, where Orca Cloud is shown at all:
 * - `sign-in`: nobody is signed in and sign-in is set up (Run on's `needs-sign-in`); the row signs in.
 *   `cloud.bots` is only known after.
 * - `not-on`: signed in, but the account doesn't have `cloud.bots`; the row says so, disabled.
 * Null: Orca Cloud is placeable (`create`) or not shown at all.
 */
export type CloudBotsOfferGap = 'sign-in' | 'not-on'

export function cloudBotsOfferGapFor(auth: OrcaProfileAuthStatus | null): CloudBotsOfferGap | null {
  if (!auth || !orcaCloudEnabledFor(auth)) {
    return null
  }
  if (auth.state === 'connected') {
    return cloudBotsAccessFor(auth) === 'create' ? null : 'not-on'
  }
  return auth.configured ? 'sign-in' : null
}

// Fixtures pin the answers; null follows the account. A pinned access reads as a team admin unless
// the admin answer is pinned too.
let pinned: CloudBotsAccess | null = null
let pinnedAdmin: boolean | null = null
const pinListeners = new Set<() => void>()

export function setCloudBotsAccessForFixtures(
  value: CloudBotsAccess | null,
  options: { admin?: boolean } = {}
): void {
  pinned = value
  pinnedAdmin = options.admin ?? null
  pinListeners.forEach((listener) => listener())
}

function usePins(): { access: CloudBotsAccess | null; admin: boolean | null } {
  const access = useSyncExternalStore(
    (listener) => {
      pinListeners.add(listener)
      return () => pinListeners.delete(listener)
    },
    () => pinned
  )
  const admin = useSyncExternalStore(
    (listener) => {
      pinListeners.add(listener)
      return () => pinListeners.delete(listener)
    },
    () => pinnedAdmin
  )
  return { access, admin }
}

/**
 * Whether the signed-in person is an owner or admin of the active team: creating a cloud bot (and
 * reading the repos it can use) is theirs (connector `admins_only`). UI only, like the rest.
 */
export function useCloudBotsTeamAdmin(): boolean {
  const fromAccount = useAppStore((s) => isActiveTeamAdmin(s.orcaProfileAuthStatus))
  const pins = usePins()
  return pins.admin ?? (pins.access !== null ? true : fromAccount)
}

export function useCloudBotsAccess(): CloudBotsAccess {
  const fromAccount = useAppStore((s) => cloudBotsAccessFor(s.orcaProfileAuthStatus))
  const pin = usePins().access
  // The web client has no main process to hold the bots token.
  const bridged = typeof window !== 'undefined' && Boolean(window.api?.cloudBots)
  return pin ?? (bridged ? fromAccount : 'off')
}

/** New bot's Orca Cloud row when it can't place a bot yet (`cloudBotsOfferGapFor`). */
export function useCloudBotsOfferGap(): CloudBotsOfferGap | null {
  const fromAccount = useAppStore((s) => cloudBotsOfferGapFor(s.orcaProfileAuthStatus))
  const pinned = usePins().access !== null
  const bridged = typeof window !== 'undefined' && Boolean(window.api?.cloudBots)
  return !pinned && bridged ? fromAccount : null
}
