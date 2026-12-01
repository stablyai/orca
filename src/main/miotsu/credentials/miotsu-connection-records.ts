import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import { parseOrigin } from '../../../shared/saelix-connect/discovery-url'
import { isMiotsuInstallationId } from '../../../shared/miotsu/miotsu-identity'
import type {
  MiotsuConnectionStatus,
  MiotsuLevel,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuAuthenticationPin } from '../../../shared/miotsu/miotsu-connection-types'

const MAX_CONNECTIONS = 64

export function miotsuLevelForManifest(manifest: SaelixConnectManifest): MiotsuLevel {
  const names = new Set(manifest.capabilities.map((capability) => capability.name))
  if (!manifest.api.authentication || manifest.api.authentication.length === 0) {
    return 1
  }
  if (!names.has('tokens.revoke')) {
    return 1
  }
  let level: MiotsuLevel = 2
  if (
    names.has('issues.create') &&
    names.has('issues.transition') &&
    names.has('comments.create')
  ) {
    level = 3
  }
  if (level === 3 && names.has('pullRequests.link') && names.has('agentContext.read')) {
    level = 4
  }
  return level
}

export function parseStoredMiotsuConnections(value: unknown): MiotsuStoredConnection[] {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.connections)) {
    return []
  }
  const parsed: MiotsuStoredConnection[] = []
  for (const candidate of value.connections.slice(0, MAX_CONNECTIONS)) {
    const connection = parseStoredMiotsuConnection(candidate)
    if (connection !== null) {
      parsed.push(connection)
    }
  }
  return parsed
}

export function parseStoredMiotsuConnection(value: unknown): MiotsuStoredConnection | null {
  if (!isRecord(value)) {
    return null
  }
  if (
    value.version !== 1 ||
    typeof value.installationId !== 'string' ||
    !isMiotsuInstallationId(value.installationId) ||
    typeof value.apiOrigin !== 'string' ||
    parseOrigin(value.apiOrigin) !== value.apiOrigin ||
    typeof value.account !== 'string' ||
    value.account.length === 0 ||
    typeof value.apiBaseUrl !== 'string' ||
    typeof value.manifestOrigin !== 'string' ||
    parseOrigin(value.manifestOrigin) !== value.manifestOrigin ||
    typeof value.webOrigin !== 'string' ||
    parseOrigin(value.webOrigin) !== value.webOrigin ||
    typeof value.loopbackHttp !== 'boolean' ||
    !isAuthenticationPin(value.authentication) ||
    !isPinnedAddresses(value.pinnedAddresses) ||
    !isLevel(value.level) ||
    !isStringArray(value.scopes) ||
    !isNullableString(value.expiresAt) ||
    typeof value.connectedAt !== 'string' ||
    !isNullableString(value.lastVerifiedAt)
  ) {
    return null
  }
  const manifest = readManifest(value.manifest, value.manifestOrigin, value.loopbackHttp)
  if (manifest === null) {
    return null
  }
  return {
    version: 1,
    installationId: value.installationId,
    apiOrigin: value.apiOrigin,
    account: value.account,
    apiBaseUrl: value.apiBaseUrl,
    manifestOrigin: value.manifestOrigin,
    webOrigin: value.webOrigin,
    loopbackHttp: value.loopbackHttp,
    authentication: value.authentication,
    pinnedAddresses: value.pinnedAddresses,
    level: value.level,
    scopes: value.scopes,
    expiresAt: value.expiresAt,
    connectedAt: value.connectedAt,
    lastVerifiedAt: value.lastVerifiedAt,
    manifest
  }
}

export function toMiotsuConnectionStatus(
  connection: MiotsuStoredConnection,
  credentialPresent: boolean
): MiotsuConnectionStatus {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account,
    application: {
      id: connection.manifest.application.id,
      name: connection.manifest.application.name,
      ...(connection.manifest.application.version === undefined
        ? {}
        : { version: connection.manifest.application.version })
    },
    apiBaseUrl: connection.apiBaseUrl,
    webOrigin: connection.webOrigin,
    level: connection.level,
    scopes: connection.scopes,
    expiresAt: connection.expiresAt,
    connectedAt: connection.connectedAt,
    lastVerifiedAt: connection.lastVerifiedAt,
    credentialPresent
  }
}

function readManifest(
  value: unknown,
  manifestOrigin: string,
  loopbackHttp: boolean
): SaelixConnectManifest | null {
  if (!isRecord(value)) {
    return null
  }
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    return null
  }
  const parsed = parseDiscoveryManifestJson(text, {
    manifestOrigin,
    ...(loopbackHttp ? { allowLoopbackHttp: true } : {})
  })
  return parsed.ok ? parsed.manifest : null
}

function isAuthenticationPin(value: unknown): value is MiotsuAuthenticationPin {
  if (!isRecord(value) || value.type !== 'api-key') {
    return false
  }
  if (value.header === 'x-api-key') {
    return value.scheme === undefined
  }
  return value.header === 'Authorization' && value.scheme === 'Bearer'
}

function isPinnedAddresses(value: unknown): value is Record<string, readonly string[]> {
  if (!isRecord(value)) {
    return false
  }
  return Object.values(value).every(
    (addresses) => isStringArray(addresses) && addresses.every((address) => address.length > 0)
  )
}

function isLevel(value: unknown): value is MiotsuLevel {
  return value === 1 || value === 2 || value === 3 || value === 4
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
