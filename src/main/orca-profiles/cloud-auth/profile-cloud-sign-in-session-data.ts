import { resetCloudOfflineData } from '../../hosted-sandbox/cloud-offline-reset'

/**
 * The sleeping-workspace read path's per-account state (a reader key in the OS keychain, and its
 * pins). It lives in the desktop app, which installs these at startup; orcad, which also signs in
 * and out, has no keychain and no reader key, so without them there is nothing to clear.
 */
export type CloudAccountReadStateHooks = {
  clear: (profileId: string, userDataPath: string) => Promise<void>
  revokeBestEffort: () => Promise<void>
}
let readStateHooks: CloudAccountReadStateHooks | null = null

export function installCloudAccountReadStateHooks(hooks: CloudAccountReadStateHooks): void {
  readStateHooks = hooks
}

/** Revokes this device's reader key server-side; bounded, and never fails a sign-out. */
export async function revokeCloudReaderKeyBestEffort(): Promise<void> {
  await readStateHooks?.revokeBestEffort()
}

/**
 * Cloud setup sign-in: the authorize page shows the setup account step, and once signed in
 * the same browser tab continues to whatever `afterSignIn` returns (the setup session's URL).
 */
export type OrcaCloudSetupSignIn = {
  authorizeParams: Record<string, string>
  afterSignIn: () => Promise<string | null>
}

/** Browser sign-in endings that are the person stopping, not a failure to report. */
export const ORCA_CLOUD_AUTH_STOPPED_ERRORS: ReadonlySet<string> = new Set([
  'orca_cloud_auth_timeout',
  'orca_cloud_auth_denied',
  'orca_cloud_auth_cancelled'
])

/** Drops what belonged to the signed-out account on this profile. */
export async function clearSignedOutCloudData(
  profileId: string,
  userDataPath: string
): Promise<void> {
  // Cached Orca Cloud transcripts and queued prompts belong to the signed-out account.
  resetCloudOfflineData()
  // The next account signed in on this profile gets its own reader key and pins.
  await readStateHooks?.clear(profileId, userDataPath)
}
