import type { OrcaPushPayload } from '../payload-identity/push-payload'

export type NativeDismissal = {
  rememberAll(payloads: readonly OrcaPushPayload[]): Promise<void>
  wasDismissed(payload: OrcaPushPayload & { redactedNotificationId: string }): Promise<boolean>
}
// Android and web use JavaScript storage; iOS requires the native ledger.
export const nativePushDismissal: NativeDismissal | null = null
