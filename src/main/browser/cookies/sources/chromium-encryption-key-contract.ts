import type { LinuxCookieKeyFailure } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type EncryptionKeyResult =
  | {
      mode: 'aes-128-cbc'
      keysByVersion: Partial<Record<'v10' | 'v11', Buffer>>
      // Linux empty-password keys; CBC can't reject a wrong key, so these count only when the host hash matches.
      hostVerifiedKeysByVersion?: Partial<Record<'v10' | 'v11', Buffer>>
      // Linux v12: AES-256-GCM keys from the XDG desktop portal secret; GCM rejects the wrong ones.
      portalKeys?: readonly Buffer[]
      keyringUnavailable?: boolean
      keyringFailure?: LinuxCookieKeyFailure
      portalKeyFailure?: LinuxCookieKeyFailure
    }
  | { mode: 'aes-256-gcm'; key: Buffer }
