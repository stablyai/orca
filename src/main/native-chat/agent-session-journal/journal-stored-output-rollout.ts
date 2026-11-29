import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  cachedRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag
} from '../../updater/rollout/rollout-flags'

/** Before a writer starts, so the saved kill switch applies from the launch's first write. */
export function loadJournalStoredOutputRollout(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/** Compressed tool-output writes for this launch: on unless the rollout block turned them off. */
export function journalStoredOutputWritesForLaunch(): boolean {
  if (!hasAppEnvironment()) {
    return true
  }
  return resolveRolloutFlag('journal-stored-output-writes', {
    config: cachedRolloutConfig(),
    appVersion: getAppEnvironment().getVersion(),
    installId: null
  })
}
