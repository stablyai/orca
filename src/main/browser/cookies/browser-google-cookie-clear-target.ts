import { browserRouteBindingRevision } from '../routing/partitions/browser-route-partition-binding-store'
import { beginCookiePartitionClear } from './refresh/browser-cookie-import-record'
import { app } from 'electron'
import { skipPendingWslMoveBrowserCookieCopies } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-ledger'
import type {
  BrowserCookieImportResult,
  BrowserSessionProfile
} from '../../../shared/browser/workspaces/browser-workspace-types'
import type { GoogleCookieClearLocalTarget } from '../../../shared/browser/cookies/browser-google-cookie-clear'
import {
  boundRoutePartition,
  clientGoogleCookieClearTarget
} from './client-route/browser-client-route-cookie-bindings'
import { retainCookieCopyPartition } from '../routing/partitions/browser-route-partition-retention'
import { isBrowserRoutePartitionRetiring } from '../routing/partitions/browser-route-partition-retirement-gate'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { verifyClientCookiePairing } from './client-route/browser-client-cookie-pairing'
import { restoreBrowserRoutePartitionSessionCookies } from './session-restore/browser-session-cookie-route-restore'
import {
  routeSnapshotPath,
  snapshotPath
} from './session-restore/browser-session-cookie-snapshot-file'

export async function googleCookieClearLocalTarget(
  profileId: string,
  environmentId: string | null,
  pairingRevision?: number
): Promise<GoogleCookieClearLocalTarget | null> {
  if (environmentId) {
    const pairing = await verifyClientCookiePairing(environmentId, pairingRevision)
    if (!pairing?.isCurrent()) {
      throw new Error('The browser profile connection changed. Try again.')
    }
    return pairing.live
      ? clientGoogleCookieClearTarget(environmentId, profileId, pairing.live)
      : null
  }
  return desktopGoogleCookieClearTarget(profileId)
}

function desktopGoogleCookieClearTarget(profileId: string): GoogleCookieClearLocalTarget {
  const profile = browserSessionRegistry.getProfile(profileId)
  if (!profile) {
    throw new Error('Browser profile not found')
  }
  return { profileId, environmentId: null, partition: profile.partition, routeIdentity: null }
}

export async function clearGoogleCookiesForLocalTarget(target: GoogleCookieClearLocalTarget) {
  const { profileId, environmentId, partition } = target
  const pairing = environmentId
    ? await verifyClientCookiePairing(environmentId, target.pairingRevision)
    : null
  const identity = pairing?.live
  if (environmentId && !identity) {
    throw new Error('The browser profile connection changed. Try again.')
  }
  let verifiedRevision: number | undefined
  const resolve = (): string | null => {
    if (
      pairing?.isCurrent() &&
      verifiedRevision === browserRouteBindingRevision() &&
      !isBrowserRoutePartitionRetiring(partition)
    ) {
      return partition
    }
    if (pairing && !pairing.isCurrent()) {
      throw new Error('The browser profile connection changed. Try again.')
    }
    const current =
      environmentId && identity
        ? clientGoogleCookieClearTarget(environmentId, profileId, identity)
        : desktopGoogleCookieClearTarget(profileId)
    if (
      current.partition !== partition ||
      current.routeIdentity !== target.routeIdentity ||
      isBrowserRoutePartitionRetiring(partition)
    ) {
      throw new Error('The browser profile connection changed. Try again.')
    }
    if (!identity) {
      return partition
    }
    const bound = boundRoutePartition(identity, profileId)
    if (bound === partition) {
      verifiedRevision = browserRouteBindingRevision()
    }
    return bound
  }
  const validate = (): void => {
    if (resolve() !== partition) {
      throw new Error('The browser profile connection changed. Try again.')
    }
  }
  const excludeFromMove = (): void => {
    if (environmentId) {
      skipPendingWslMoveBrowserCookieCopies(
        app.getPath('userData'),
        environmentId,
        profileId,
        'google'
      )
    }
  }
  if (resolve() === null) {
    // Cancel an open picker without allocating a binding or opening a Chromium session.
    excludeFromMove()
    beginCookiePartitionClear(partition, 'google')()
    return 'empty' as const
  }
  const release = environmentId ? retainCookieCopyPartition(partition) : undefined
  try {
    if (environmentId) {
      await restoreBrowserRoutePartitionSessionCookies(partition, { allowUnreadSnapshot: true })
    }
    const { clearGoogleCookiesFromPartition } = await import('./browser-google-cookie-clear')
    if (
      environmentId &&
      !(await verifyClientCookiePairing(environmentId, target.pairingRevision))?.live
    ) {
      throw new Error('The browser profile connection changed. Try again.')
    }
    validate()
    return await clearGoogleCookiesFromPartition(
      partition,
      validate,
      environmentId ? routeSnapshotPath(partition) : snapshotPath(profileId),
      excludeFromMove
    )
  } finally {
    release?.()
  }
}

export function retainLocalGoogleCookieClearTarget(
  result: Extract<BrowserCookieImportResult, { ok: true }>,
  profile: BrowserSessionProfile,
  profileId: string
): BrowserCookieImportResult {
  return {
    ...result,
    profileId,
    googleCookieClearTarget: {
      label: profile.label,
      local: {
        profileId: profile.id,
        environmentId: null,
        partition: profile.partition,
        routeIdentity: null
      }
    }
  }
}
