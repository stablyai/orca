import { pacedFramesDisabled } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-paced-frame'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag
} from '../../../../updater/rollout/rollout-flags'

let savedFlagsRead = false

/** Settles even when the file is missing or unreadable, so pacing can't stay off for want of it. */
export async function loadPacedFramesRollout(): Promise<void> {
  if (hasAppEnvironment()) {
    await loadCachedRolloutConfig()
    savedFlagsRead = true
  }
}

/**
 * Only the desktop app receives the rollout block; a headless host has the environment variable.
 * False until the saved block is read: a session can start pacing late, but once started can't stop.
 */
export function pacedFramesEnabled(): boolean {
  if (pacedFramesDisabled()) {
    return false
  }
  return (
    !hasAppEnvironment() ||
    (savedFlagsRead &&
      resolveRolloutFlag('mobile-paced-frames', {
        config: latestRolloutConfig(),
        appVersion: getAppEnvironment().getVersion(),
        installId: null
      }))
  )
}
