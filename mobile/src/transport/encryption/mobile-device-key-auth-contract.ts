import type { MobileE2EEV2AuthCredential } from './mobile-e2ee-v2-physical-channel'

export type MobileDeviceKeyRejectionDisposition = 'retry' | 'fallback-to-token' | 'reject'

export type MobileDeviceKeyAuthSession = {
  readonly authCredential?: MobileE2EEV2AuthCredential
  readonly deviceKeyId: string | null
  /** True when the bearer token was already scrubbed to a migrated sentinel but Keychain has not loaded the key yet. */
  readonly credentialNotReady?: boolean
  onAuthenticated: () => void
  onAuthRejected: (error?: unknown) => MobileDeviceKeyRejectionDisposition
}

export type PrepareMobileDeviceKeyAuth = (allowDeviceKey: boolean) => MobileDeviceKeyAuthSession
