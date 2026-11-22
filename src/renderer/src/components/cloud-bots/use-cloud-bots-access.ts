// Whether this account sees Orca Cloud bots (DESIGN 9): `create` (`cloud.bots`) offers Orca Cloud
// under New bot; `read` (`cloud.bots.read` only) keeps existing cloud bots and their history open.
// UI only: the connector enforces both on every request.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { orcaCloudEnabledFor } from '@/hooks/useOrcaCloudEnabled'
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

// Fixtures pin the answer; null follows the account.
let pinned: CloudBotsAccess | null = null
const pinListeners = new Set<() => void>()

export function setCloudBotsAccessForFixtures(value: CloudBotsAccess | null): void {
  pinned = value
  pinListeners.forEach((listener) => listener())
}

export function useCloudBotsAccess(): CloudBotsAccess {
  const fromAccount = useAppStore((s) => cloudBotsAccessFor(s.orcaProfileAuthStatus))
  const pin = useSyncExternalStore(
    (listener) => {
      pinListeners.add(listener)
      return () => pinListeners.delete(listener)
    },
    () => pinned
  )
  // The web client has no main process to hold the bots token.
  const bridged = typeof window !== 'undefined' && Boolean(window.api?.cloudBots)
  return pin ?? (bridged ? fromAccount : 'off')
}
