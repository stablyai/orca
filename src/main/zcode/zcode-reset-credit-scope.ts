import { createHmac, randomBytes } from 'node:crypto'

let hostScopeKey = randomBytes(32)

/** Confirmed use retires old dialogs even if the client never receives the successful reply. */
export function retireZcodeResetCreditConfirmations(): void {
  hostScopeKey = randomBytes(32)
}

/** A confirmation from another host, account, or host lifetime must not spend a credit. */
export function zcodeResetCreditScope(accountId: string): string {
  return `v1:${createHmac('sha256', hostScopeKey).update(accountId).digest('base64url')}`
}
