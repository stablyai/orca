import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import { parseOrigin } from '../../../shared/saelix-connect/discovery-url'
import { evaluateMiotsuAuthentication } from '../../../shared/miotsu/miotsu-authentication'
import {
  evaluateMiotsuCapabilities,
  selectMiotsuV1Scopes
} from '../../../shared/miotsu/miotsu-capabilities'
import { miotsuConnectionKey } from '../../../shared/miotsu/miotsu-connection-key'
import type {
  MiotsuAuthenticationDecision,
  MiotsuAuthenticationPin,
  MiotsuConnection,
  MiotsuPendingConfirmation,
  MiotsuPinnedAddresses
} from '../../../shared/miotsu/miotsu-connection-types'
import type { MiotsuConnectionError } from '../../../shared/miotsu/miotsu-connection-error'
import { isMiotsuInstallationId } from '../../../shared/miotsu/miotsu-identity'

export type MiotsuConnectionTrustOptions = {
  manifestOrigin: string
  confirmedApiOrigin?: boolean
  pinnedAuthentication?: MiotsuAuthenticationPin
  confirmedAuthentication?: boolean
  implementedCapabilities?: Readonly<Record<string, number>>
  pinnedAddresses?: MiotsuPinnedAddresses
}

export type MiotsuConnectionTrustResult =
  | { ok: true; connection: MiotsuConnection }
  | { ok: false; error: MiotsuConnectionError }

/**
 * Applies consumer rules after the shared S0B validator: origin binding, lowercase identity,
 * pinned authentication, capability enablement and the v1 scope set.
 */
export function evaluateMiotsuConnectionTrust(
  manifest: SaelixConnectManifest,
  options: MiotsuConnectionTrustOptions
): MiotsuConnectionTrustResult {
  if (!isMiotsuInstallationId(manifest.installation.id)) {
    return {
      ok: false,
      error: {
        code: 'identity_invalid',
        message: 'installation.id must be a lowercase canonical UUID',
        path: '/installation/id'
      }
    }
  }
  const apiOrigin = parseOrigin(manifest.api.baseUrl)
  const webOrigin = parseOrigin(manifest.web.baseUrl)
  if (apiOrigin === null || webOrigin === null) {
    return {
      ok: false,
      error: {
        code: 'url_origin_rejected',
        message: 'the manifest carries an unusable API or web origin'
      }
    }
  }
  if (webOrigin !== options.manifestOrigin) {
    return {
      ok: false,
      error: {
        code: 'url_origin_rejected',
        message: 'web.baseUrl must have the manifest origin',
        path: '/web/baseUrl'
      }
    }
  }

  const pending: MiotsuPendingConfirmation[] = []
  if (apiOrigin !== options.manifestOrigin && options.confirmedApiOrigin !== true) {
    pending.push({ kind: 'api_origin', origin: apiOrigin })
  }

  const authentication = resolveAuthentication(manifest, options, pending)
  const capabilities = evaluateMiotsuCapabilities(
    manifest.capabilities,
    options.implementedCapabilities
  )
  const declaredScopes = manifest.api.authentication
    ?.map((method) => method.scopes)
    .filter((scopes): scopes is string[] => scopes !== undefined)
  const scopes =
    manifest.api.authentication === undefined || manifest.api.authentication.length === 0
      ? { accepted: [], refused: [] }
      : declaredScopes === undefined || declaredScopes.length === 0
        ? selectMiotsuV1Scopes()
        : selectMiotsuV1Scopes(declaredScopes.flat())

  return {
    ok: true,
    connection: {
      key: miotsuConnectionKey(manifest.installation.id, apiOrigin),
      manifest,
      manifestOrigin: options.manifestOrigin,
      webOrigin,
      apiOrigin,
      apiBaseUrl: manifest.api.baseUrl,
      loopbackHttp:
        manifest.api.baseUrl.startsWith('http:') || manifest.web.baseUrl.startsWith('http:'),
      authentication,
      capabilities,
      scopes,
      interfaces: { mcp: manifest.interfaces.mcp?.available === true ? 'ignored' : 'absent' },
      pinnedAddresses: options.pinnedAddresses ?? {},
      pendingConfirmations: pending
    }
  }
}

function resolveAuthentication(
  manifest: SaelixConnectManifest,
  options: MiotsuConnectionTrustOptions,
  pending: MiotsuPendingConfirmation[]
): MiotsuAuthenticationDecision {
  const decision = evaluateMiotsuAuthentication(manifest, options.pinnedAuthentication)
  if (decision.status !== 'reconfirmation_required') {
    return decision
  }
  if (options.confirmedAuthentication !== true) {
    pending.push({
      kind: 'authentication',
      pinned: decision.pinned,
      next: decision.next
    })
    return decision
  }
  if (decision.next === null) {
    return { status: 'none' }
  }
  return { status: 'pinned', pin: decision.next }
}
