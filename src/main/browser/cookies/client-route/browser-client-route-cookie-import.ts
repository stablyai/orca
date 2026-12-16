import { verifyClientCookieTarget } from './browser-client-cookie-pairing'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { recordClientRouteCookieImportSource } from './client-route-cookie-import-source-store'
import {
  clientCookieTargetKey,
  clientHostCookieTargetKey,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import {
  browserCookieImportSource,
  cookieFileImportSource,
  importIntoRoutePartition,
  type RouteCookieImportSource
} from '../route-partition/browser-route-partition-cookie-import'
import {
  bindRoutePartition,
  clientGoogleCookieClearTarget,
  boundRoutePartition,
  deriveRoutePartition
} from './browser-client-route-cookie-bindings'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { validateBrowserRouteProfile } from '../../routing/sessions/browser-route-profile-validation'
import { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { shouldUpdateCookieImportBadge } from '../imports/cookie-import-transaction'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import { browserClientPageCookieJar } from '../../client-pages/lifecycle/browser-client-page-cookie-jars'

export { bindRoutePartition, boundRoutePartition }

type ClientRouteCookieImportTarget = {
  pairingRevision: number | null
  environmentId: string
  browserProfileId: string
  /** The server's metadata for its profile, whose id names no profile on this desktop. */
  profile?: unknown
  /** Fill this page's own jar (its profile and network host), not the profile's server jar. */
  browserPageId?: string
}

export type ClientRouteCookieImportRequest = ClientRouteCookieImportTarget & {
  browserFamily: string
  browserProfile?: string
  cookieImportOptions?: CookieImportOptions
}

/** Main derives the destination partition; null delegates to the server-side import RPC. */
export async function importCookiesIntoClientRoutePartition(
  request: ClientRouteCookieImportRequest
): Promise<BrowserCookieImportResult | null> {
  return importIntoClientRoutePartition(
    request,
    async () => browserCookieImportSource(request),
    request.cookieImportOptions?.expectedGeneration
  )
}

/** Null when this desktop does not host the environment's pages; a remote file is never read. */
export async function importCookieFileIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult | null> {
  return importIntoClientRoutePartition(target, () => cookieFileImportSource(pickFile))
}

async function importIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  resolveSource: () => Promise<RouteCookieImportSource | BrowserCookieImportFailure>,
  expectedGeneration?: number
): Promise<BrowserCookieImportResult | null> {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
  let isPairingCurrent: (() => boolean) | undefined
  const pairingValid = async (): Promise<boolean> => {
    const pairing = await verifyClientCookieTarget(
      target.environmentId,
      target.pairingRevision,
      target.browserPageId
    )
    if (!pairing?.isCurrent()) {
      return false
    }
    isPairingCurrent = pairing.isCurrent
    return pairing.live && routeIdentity
      ? sameClientRouteIdentity(pairing.live, routeIdentity)
      : pairing.live === routeIdentity
  }
  if (!routeIdentity) {
    if (!(await pairingValid())) {
      return browserCookieImportFailure('serverRepaired')
    }
    // A page's import never falls back to the server's own store.
    return target.browserPageId === undefined ? null : browserCookieImportFailure('connectionEnded')
  }
  if (target.pairingRevision !== null && target.pairingRevision !== routeIdentity.pairingRevision) {
    return browserCookieImportFailure('serverRepaired')
  }
  const destination =
    target.browserPageId === undefined
      ? profileJarDestination(routeIdentity, target, expectedGeneration)
      : pageJarDestination(
          routeIdentity,
          target.environmentId,
          target.browserPageId,
          target.browserProfileId,
          expectedGeneration
        )
  if ('reason' in destination) {
    return destination
  }
  const hostKey = clientHostCookieTargetKey(target.environmentId)
  const profileKey = clientCookieTargetKey(target.environmentId, destination.profileId)
  const hostEpoch = readCookieTargetEpoch(hostKey)
  const profileEpoch = readCookieTargetEpoch(profileKey)
  destination.isEpochCurrent = () => {
    const current = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
    return (
      isPairingCurrent?.() === true &&
      current !== null &&
      sameClientRouteIdentity(current, routeIdentity) &&
      readCookieTargetEpoch(hostKey) === hostEpoch &&
      readCookieTargetEpoch(profileKey) === profileEpoch
    )
  }
  destination.isTargetLive = pairingValid
  const imported = await importIntoRoutePartition(destination, async () => {
    if (!(await pairingValid()) || !destination.isEpochCurrent?.()) {
      return browserCookieImportFailure('serverRepaired')
    }
    if (destination.pageOwned && !destination.currentPartition()) {
      return browserCookieImportFailure('pageChanged')
    }
    return resolveSource()
  })
  if (!imported.ok) {
    return imported
  }
  const generationStillValid = imported.isCurrent
  if (!generationStillValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const { importedCookies, refresh } = imported.result.summary
  const notifyHost = (): void =>
    browserSessionRegistry.onProfilesChanged?.(toRuntimeExecutionHostId(target.environmentId))
  if (
    shouldUpdateCookieImportBadge(imported.result.summary) &&
    destination.isProfileJar(imported.partition)
  ) {
    // Badge this desktop’s server-route jar, rather than the local profile jar.
    await recordClientRouteCookieImportSource({
      partition: imported.partition,
      route: target.environmentId,
      profileId: destination.profileId,
      source: { ...imported.source.badge, importedAt: Date.now() },
      isAuthorized: generationStillValid,
      onCommit: notifyHost
    })
  } else if (importedCookies > 0 || refresh?.recordRevision) {
    notifyHost()
  }
  if (!generationStillValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const result = { ...imported.result, profileId: destination.profileId }
  return destination.label === null
    ? result
    : {
        ...result,
        googleCookieClearTarget: {
          label: destination.label,
          local: clientGoogleCookieClearTarget(
            target.environmentId,
            destination.profileId,
            routeIdentity
          )
        }
      }
}

type ClientRouteJarDestination = Parameters<typeof importIntoRoutePartition>[0] & {
  profileId: string
  /** True when the filled jar is the one the profile's Settings badge describes. */
  isProfileJar: (partition: string) => boolean
  /** Null for a page's jar, which the Google cookie clear can't re-derive. */
  label: string | null
}

function sameClientRouteIdentity(left: ClientRouteIdentity, right: ClientRouteIdentity): boolean {
  return (
    left.pairingAuthorityConnectionIdentity === right.pairingAuthorityConnectionIdentity &&
    left.orcaProfileId === right.orcaProfileId &&
    left.authorityConnectionIdentity === right.authorityConnectionIdentity &&
    left.executionHostIdentity === right.executionHostIdentity &&
    left.storageScope === right.storageScope
  )
}

function profileJarDestination(
  routeIdentity: ClientRouteIdentity,
  target: ClientRouteCookieImportTarget,
  expectedGeneration?: number
): ClientRouteJarDestination | BrowserCookieImportFailure {
  let label: string
  try {
    validateBrowserRouteProfile(target.browserProfileId, target.profile)
    label = profileLabel(target)
  } catch {
    return browserCookieImportFailure('profileNotFound')
  }
  const isSamePairing = (): boolean => {
    const current = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
    return current !== null && sameClientRouteIdentity(current, routeIdentity)
  }
  return {
    peekPartition: () => deriveRoutePartition(routeIdentity, target.browserProfileId).partition,
    expectedGeneration,
    // Bind only while the pairing that initiated this request is still live; never bind a stale pairing.
    bindPartition: () =>
      isSamePairing()
        ? bindRoutePartition(routeIdentity, target.browserProfileId, target.profile)
        : null,
    currentPartition: () => settledRoutePartition(target),
    // Re-pairing while picking or importing changes the destination; reject a stale success.
    routeChanged: (settled) =>
      browserCookieImportFailure(settled === null ? 'connectionEnded' : 'serverRepaired'),
    profileId: target.browserProfileId,
    isProfileJar: () => true,
    label
  }
}

/** Pages on an SSH host or WSL distro behind the server keep their own jar; only the page knows it. */
function pageJarDestination(
  routeIdentity: ClientRouteIdentity,
  environmentId: string,
  browserPageId: string,
  profileId: string,
  expectedGeneration?: number
): ClientRouteJarDestination | BrowserCookieImportFailure {
  const jar = browserClientPageCookieJar(environmentId, browserPageId)
  if (jar?.browserProfileId !== profileId) {
    return browserCookieImportFailure('pageChanged')
  }
  const currentPartition = (): string | null => {
    const live = browserClientPageCookieJar(environmentId, browserPageId)
    return live?.browserProfileId === profileId && live.partition === jar.partition
      ? live.partition
      : null
  }
  return {
    pageOwned: true,
    peekPartition: currentPartition,
    expectedGeneration,
    bindPartition: currentPartition,
    currentPartition,
    // A closed page or a profile switch would make success describe another jar.
    routeChanged: () => browserCookieImportFailure('pageChanged'),
    profileId,
    isProfileJar: (partition) =>
      deriveRoutePartition(routeIdentity, profileId).partition === partition,
    label: null
  }
}

function profileLabel(target: ClientRouteCookieImportTarget): string {
  if (target.profile) {
    return BrowserClientProfileMetadata.parse(target.profile).label
  }
  const profile = browserSessionRegistry.getProfile(target.browserProfileId)
  if (!profile) {
    throw new Error('browser_route_partition_profile_unavailable')
  }
  return profile.label
}

function settledRoutePartition(target: ClientRouteCookieImportTarget): string | null {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
  return routeIdentity ? boundRoutePartition(routeIdentity, target.browserProfileId) : null
}

type ClientRouteIdentity = NonNullable<
  ReturnType<typeof getPairedRuntimeBrowserClientRouteIdentity>
>
