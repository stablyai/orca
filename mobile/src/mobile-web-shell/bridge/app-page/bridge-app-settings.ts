import * as z from 'zod'
import { TAILSCALE_STATES } from '../../../tailscale/tailscale-state'

/** What the app's Settings page shows that only the app knows. */
export const BridgeAppSettingsSchema = z.object({
  /** 'system', 'light' or 'dark'. */
  appearance: z.string().max(16),
  /** 'system' or a UI locale. */
  language: z.string().max(16),
  version: z.string().max(64).optional(),
  /** The version with its build number, as About shows it. */
  versionLabel: z.string().max(96).optional(),
  appUpdate: z
    .object({
      /** False where the app has nowhere to ask, as on Google Play. */
      canCheck: z.boolean(),
      checking: z.boolean(),
      lastCheckedAt: z.number().nullable(),
      available: z.string().max(64).nullable()
    })
    .optional()
    .catch(undefined),
  /** This app can transcribe dictation on the phone itself. */
  phoneSpeech: z.boolean().catch(false),
  /** Absent without the native module. 'off' still offers setup. */
  tailscaleState: z.enum(TAILSCALE_STATES).optional().catch(undefined),
  /** Absent while phone sign-in is off or not known yet; `email` once signed in. */
  account: z
    .object({
      email: z.string().max(320).nullable(),
      /** The service ended the sign-in by itself. */
      signedOut: z.boolean().catch(false)
    })
    .optional()
    .catch(undefined),
  /** Removed computers whose stored key could not be deleted. */
  credentialCleanup: z
    .object({ ids: z.array(z.string().max(256)).max(64), storageUnreadable: z.boolean() })
    // Not knowing is not the same as nothing left.
    .catch({ ids: [], storageUnreadable: true })
})
export type BridgeAppSettings = z.infer<typeof BridgeAppSettingsSchema>
