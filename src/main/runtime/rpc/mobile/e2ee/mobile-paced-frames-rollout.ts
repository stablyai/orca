import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../../../updater/rollout/rollout-flags'

let savedFlagsRead = false

/** Settles even when the file is missing or unreadable. */
export async function loadPacedFramesRollout(): Promise<void> {
  if (hasAppEnvironment()) {
    await loadCachedRolloutConfig()
    savedFlagsRead = true
  }
}

/** One host's own choice, over the flag: '1' never sends parts, '0' always does. */
function pacedFramesOverride(): boolean | null {
  const disable = process.env.ORCA_DISABLE_MOBILE_PACED_FRAMES
  return disable === '1' ? false : disable === '0' ? true : null
}

/**
 * Null until the saved flags are read. Only the desktop app receives the rollout block, so a headless
 * host stays off unless its environment variable says otherwise.
 */
export function pacedFramesEnabled(): boolean | null {
  const override = pacedFramesOverride()
  if (override !== null || !hasAppEnvironment()) {
    return override ?? false
  }
  return savedFlagsRead
    ? resolveRolloutFlag('mobile-paced-frames', {
        config: latestRolloutConfig(),
        appVersion: getAppEnvironment().getVersion(),
        installId: rolloutInstallId()
      })
    : null
}
