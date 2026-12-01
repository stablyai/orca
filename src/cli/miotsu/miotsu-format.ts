import type {
  MiotsuConnectionStatus,
  MiotsuCredentialProtection,
  MiotsuVerification
} from '../../shared/miotsu/miotsu-credential-types'

export function formatMiotsuStatus(status: MiotsuConnectionStatus): string {
  return [
    `${status.application.name}${status.application.version === undefined ? '' : ` ${status.application.version}`} — ${status.apiOrigin}`,
    `  account: ${status.account}`,
    `  installation: ${status.installationId}`,
    `  level: ${status.level}`,
    `  scopes: ${formatScopes(status.scopes)}`,
    `  expires: ${status.expiresAt ?? 'unknown'}`,
    `  connected: ${status.connectedAt}`,
    `  last verified: ${status.lastVerifiedAt ?? 'never'}`,
    `  token: ${status.credentialPresent ? 'stored in the OS keychain' : 'missing; connect again'}`
  ].join('\n')
}

export function formatMiotsuStatusList(
  connections: readonly MiotsuConnectionStatus[],
  protection: MiotsuCredentialProtection
): string {
  if (connections.length === 0) {
    return protection.kind === 'unavailable'
      ? `No saved Miotsu connections. ${protection.reason}`
      : 'No saved Miotsu connections.'
  }
  const body = connections.map(formatMiotsuStatus).join('\n\n')
  return protection.kind === 'unavailable' ? `${body}\n\nWarning: ${protection.reason}` : body
}

export function formatMiotsuVerification(verification: MiotsuVerification): string {
  return [
    `Verified ${verification.identity.applicationName} at ${verification.identity.apiOrigin}`,
    `  installation: ${verification.identity.installationId}`,
    `  account: ${verification.status.account}`,
    `  level: ${verification.level}`,
    `  scopes: ${formatScopes(verification.scopes)}`,
    `  expires: ${verification.expiresAt ?? 'unknown'}`,
    `  capabilities: ${verification.capabilities.map((capability) => `${capability.name}@${capability.version}`).join(', ') || 'none advertised'}`
  ].join('\n')
}

export function formatMiotsuDisconnect(
  connection: { installationId: string; apiOrigin: string; account: string },
  revoked: boolean
): string {
  return revoked
    ? `Revoked the Miotsu token and deleted the local credential for ${connection.account} at ${connection.apiOrigin}.`
    : `Deleted the local Miotsu credential for ${connection.account} at ${connection.apiOrigin}; the instance had no token to revoke.`
}

function formatScopes(scopes: readonly string[]): string {
  return scopes.length === 0 ? 'none' : scopes.join(', ')
}
