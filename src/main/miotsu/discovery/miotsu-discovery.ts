import {
  DISCOVERY_FAILURE_RESULTS,
  parseDiscoveryManifestJson,
  type DiscoveryFailure,
  type SaelixConnectManifest
} from '../../../shared/saelix-connect/discovery-manifest'
import { findMiotsuIdentityConflict } from '../../../shared/miotsu/miotsu-connection-key'
import type {
  MiotsuAuthenticationPin,
  MiotsuConnection,
  MiotsuConnectionKey,
  MiotsuDiscoveryResult
} from '../../../shared/miotsu/miotsu-connection-types'
import type { MiotsuConnectionError } from '../../../shared/miotsu/miotsu-connection-error'
import type { MiotsuManifestCache } from './miotsu-discovery-cache'
import { fetchMiotsuManifest, type MiotsuDiscoveryTransport } from './miotsu-discovery-fetch'
import { evaluateMiotsuConnectionTrust } from './miotsu-connection-trust'

export type DiscoverMiotsuOptions = {
  baseUrl: string
  allowLoopbackHttp?: boolean
  confirmedRedirectOrigins?: readonly string[]
  confirmedApiOrigin?: boolean
  pinnedAuthentication?: MiotsuAuthenticationPin
  confirmedAuthentication?: boolean
  implementedCapabilities?: Readonly<Record<string, number>>
  /** Connections already stored locally; a copied id at another origin is a conflict. */
  knownConnections?: readonly MiotsuConnectionKey[]
  /** The key of the stored connection whose cached manifest may be reused. */
  knownConnection?: MiotsuConnectionKey
  cache?: MiotsuManifestCache
  now?: number
  transport?: MiotsuDiscoveryTransport
  requestTimeoutMs?: number
}

/**
 * The discovery entry point a settings flow calls. It never prompts and never sends a credential:
 * it returns a connected result, the confirmations the user must give, or a typed failure.
 */
export async function discoverMiotsu(
  options: DiscoverMiotsuOptions
): Promise<MiotsuDiscoveryResult> {
  const now = options.now ?? Date.now()
  if (options.cache !== undefined && options.knownConnection !== undefined) {
    const cached = options.cache.get(options.knownConnection, now)
    if (cached !== null) {
      return finalize(cached.manifest, cached.manifestOrigin, true, options, null)
    }
  }

  const fetched = await fetchMiotsuManifest({
    baseUrl: options.baseUrl,
    ...(options.allowLoopbackHttp === undefined
      ? {}
      : { allowLoopbackHttp: options.allowLoopbackHttp }),
    ...(options.confirmedRedirectOrigins === undefined
      ? {}
      : { confirmedRedirectOrigins: options.confirmedRedirectOrigins }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs })
  })
  if (!fetched.ok) {
    return { status: 'failed', error: fetched.error }
  }

  const parsed = parseDiscoveryManifestJson(fetched.text, {
    manifestOrigin: fetched.manifestOrigin,
    ...(options.allowLoopbackHttp === undefined
      ? {}
      : { allowLoopbackHttp: options.allowLoopbackHttp })
  })
  if (!parsed.ok) {
    return { status: 'failed', error: discoveryFailureToConnectionError(parsed.failures) }
  }

  return finalize(parsed.manifest, fetched.manifestOrigin, false, options, {
    manifest: parsed.manifest,
    manifestOrigin: fetched.manifestOrigin,
    cacheControl: fetched.cacheControl
  })
}

function finalize(
  manifest: SaelixConnectManifest,
  manifestOrigin: string,
  cached: boolean,
  options: DiscoverMiotsuOptions,
  persist: {
    manifest: SaelixConnectManifest
    manifestOrigin: string
    cacheControl: string | null
  } | null
): MiotsuDiscoveryResult {
  const trust = evaluateMiotsuConnectionTrust(manifest, {
    manifestOrigin,
    ...(options.confirmedApiOrigin === undefined
      ? {}
      : { confirmedApiOrigin: options.confirmedApiOrigin }),
    ...(options.pinnedAuthentication === undefined
      ? {}
      : { pinnedAuthentication: options.pinnedAuthentication }),
    ...(options.confirmedAuthentication === undefined
      ? {}
      : { confirmedAuthentication: options.confirmedAuthentication }),
    ...(options.implementedCapabilities === undefined
      ? {}
      : { implementedCapabilities: options.implementedCapabilities })
  })
  if (!trust.ok) {
    return { status: 'failed', error: trust.error }
  }
  const conflict = findMiotsuIdentityConflict(options.knownConnections ?? [], trust.connection.key)
  if (conflict !== null) {
    return {
      status: 'failed',
      error: {
        code: 'identity_conflict',
        message: `installation ${conflict.installationId} already exists at ${conflict.existingApiOrigin}; choose one connection and re-authenticate`,
        path: '/installation/id'
      }
    }
  }
  if (persist !== null && options.cache !== undefined) {
    options.cache.set({
      manifest: persist.manifest,
      manifestOrigin: persist.manifestOrigin,
      apiOrigin: trust.connection.apiOrigin,
      cacheControl: persist.cacheControl,
      ...(options.now === undefined ? {} : { now: options.now })
    })
  }
  return resultFor(trust.connection, cached)
}

function resultFor(connection: MiotsuConnection, cached: boolean): MiotsuDiscoveryResult {
  if (connection.pendingConfirmations.length > 0) {
    return {
      status: 'confirmation_required',
      connection,
      pending: connection.pendingConfirmations
    }
  }
  return { status: 'connected', connection, cached }
}

function discoveryFailureToConnectionError(
  failures: readonly DiscoveryFailure[]
): MiotsuConnectionError {
  const first = failures[0]
  if (first === undefined) {
    return { code: 'manifest_invalid', message: 'the manifest did not validate' }
  }
  const result = DISCOVERY_FAILURE_RESULTS[first.code]
  return {
    code: result,
    message: first.message,
    ...(first.path === '' ? {} : { path: first.path })
  }
}

export {
  MIOTSU_MANIFEST_DEFAULT_TTL_MS,
  MIOTSU_MANIFEST_MAX_TTL_MS,
  MiotsuManifestCache,
  miotsuManifestCacheTtlMs
} from './miotsu-discovery-cache'
export type { MiotsuCachedManifest } from './miotsu-discovery-cache'
export {
  MAX_MIOTSU_MANIFEST_REDIRECTS,
  MIOTSU_MANIFEST_REQUEST_TIMEOUT_MS,
  fetchMiotsuManifest,
  type FetchMiotsuManifestOptions,
  type MiotsuDiscoveryTransport,
  type MiotsuManifestFetchResult
} from './miotsu-discovery-fetch'
