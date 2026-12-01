import { createHmac, randomBytes } from 'node:crypto'

const hostScopeKey = randomBytes(32)

/** A confirmation from another host, account, or host lifetime must not spend a credit. */
export function zcodeResetCreditScope(accountId: string): string {
  return `v1:${createHmac('sha256', hostScopeKey).update(accountId).digest('base64url')}`
}
