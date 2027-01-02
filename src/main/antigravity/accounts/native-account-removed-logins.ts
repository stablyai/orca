import { createHash } from 'node:crypto'
import type { AntigravityAccountVault } from './native-account-store'
import { antigravityLoginGrant } from './native-account-usage-schema'
import type { AntigravityNativeCredential } from '../credentials/native-credential-codec'

// Kept in the vault because an agy process can outlive Orca; the oldest removals drop off.
const MAX_REMOVED_LOGIN_GRANTS = 20

export function sanitizeRemovedLoginGrants(raw: unknown): string[] {
  const isGrant = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  return Array.isArray(raw) ? raw.filter(isGrant).slice(0, MAX_REMOVED_LOGIN_GRANTS) : []
}

function removalKey(login: AntigravityNativeCredential): string {
  // A non-renewable login persists only for the lifetime of this access token.
  return (
    antigravityLoginGrant(login) ??
    createHash('sha256')
      .update('access\0')
      .update(login.authMethod)
      .update('\0')
      .update(login.accessToken)
      .digest('hex')
  )
}

export function rememberRemovedLogin(
  vault: AntigravityAccountVault,
  removed: AntigravityNativeCredential
): void {
  const grant = removalKey(removed)
  vault.removedLoginGrants = [...new Set([grant, ...(vault.removedLoginGrants ?? [])])].slice(
    0,
    MAX_REMOVED_LOGIN_GRANTS
  )
}

export function isRemovedLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential
): boolean {
  return vault.removedLoginGrants?.includes(removalKey(current)) ?? false
}
