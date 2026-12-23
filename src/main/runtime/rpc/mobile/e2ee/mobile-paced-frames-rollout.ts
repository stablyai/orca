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

/** As a socket opens, so a saved kill switch is read before its phone signs in. */
export function loadPacedFramesRollout(): void {
  if (hasAppEnvironment()) {
    void loadCachedRolloutConfig()
  }
}

/** Only the desktop app receives the rollout block; a headless host has the environment variable. */
export function pacedFramesEnabled(): boolean {
  return (
    !pacedFramesDisabled() &&
    (!hasAppEnvironment() ||
      resolveRolloutFlag('mobile-paced-frames', {
        config: latestRolloutConfig(),
        appVersion: getAppEnvironment().getVersion(),
        installId: null
      }))
  )
}
