import { normalizeMiotsuAccount } from '../../../shared/miotsu/miotsu-credential-key'
import type {
  MiotsuCredentialError,
  MiotsuCredentialKey,
  MiotsuStoredConnection,
  MiotsuVerification
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuPendingConfirmation } from '../../../shared/miotsu/miotsu-connection-types'
import { parseOrigin } from '../../../shared/saelix-connect/discovery-url'
import { MiotsuCredentialStoreError } from './miotsu-credential-store'
import { toMiotsuConnectionStatus } from './miotsu-connection-records'

export const MIOTSU_VERIFY_PATH = '/projects?limit=1'
export const MIOTSU_REVOKE_PATH = '/tokens/current'
const MAX_TOKEN_LENGTH = 4096

export function normalizeMiotsuToken(value: string): string {
  if (typeof value !== 'string') {
    throw new TypeError('A Miotsu token is required')
  }
  const token = value.trim()
  if (token.length === 0) {
    throw new TypeError('A Miotsu token is required')
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new TypeError('That value is too long to be a Miotsu token')
  }
  if (/[\s\p{Cc}]/u.test(token)) {
    throw new TypeError('A Miotsu token cannot contain spaces, line breaks or control characters')
  }
  return token
}

export function normalizeMiotsuExpiry(
  value: string | null | undefined,
  now: number
): string | null {
  if (value === null || value === undefined) {
    return null
  }
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) {
    throw new TypeError('The Miotsu token expiry must be an ISO timestamp')
  }
  if (at.getTime() <= now) {
    throw new TypeError('The Miotsu token expiry must be in the future')
  }
  return at.toISOString()
}

export function normalizeSelectionOrigin(value: string): string {
  const origin = parseOrigin(value)
  if (origin === null) {
    throw new TypeError('A Miotsu API origin must be an absolute URL origin')
  }
  return origin
}

export { normalizeMiotsuAccount }

export function confirmationMessage(pending: readonly MiotsuPendingConfirmation[]): string {
  const parts = pending.map((confirmation) => {
    if (confirmation.kind === 'api_origin') {
      return `Miotsu's API is at ${confirmation.origin}. Confirm that origin before Kairo sends a token.`
    }
    if (confirmation.kind === 'authentication') {
      return 'Miotsu changed its authentication header. Confirm the new header before Kairo sends a token.'
    }
    return `Discovery redirected to ${confirmation.origin}. Confirm that origin first.`
  })
  return parts.join(' ')
}

export function invalidRequest(error: unknown): MiotsuCredentialError {
  return {
    code: 'invalid_request',
    message: error instanceof Error ? error.message : 'The Miotsu request is invalid.'
  }
}

export function storeFailure(error: unknown): MiotsuCredentialError {
  if (error instanceof MiotsuCredentialStoreError) {
    return { code: error.code, message: error.message }
  }
  return {
    code: 'storage_failed',
    message: 'Kairo could not read or write the Miotsu credential store.'
  }
}

export function connectionKey(connection: MiotsuStoredConnection): MiotsuCredentialKey {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

export function connectionIdentity(connection: MiotsuStoredConnection): {
  installationId: string
  apiOrigin: string
  account: string
} {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

export function verificationOf(connection: MiotsuStoredConnection): MiotsuVerification {
  return {
    status: toMiotsuConnectionStatus(connection, true),
    identity: {
      installationId: connection.installationId,
      apiOrigin: connection.apiOrigin,
      applicationId: connection.manifest.application.id,
      applicationName: connection.manifest.application.name
    },
    scopes: connection.scopes,
    level: connection.level,
    expiresAt: connection.expiresAt,
    capabilities: connection.manifest.capabilities.map(({ name, version }) => ({
      name,
      version
    }))
  }
}
