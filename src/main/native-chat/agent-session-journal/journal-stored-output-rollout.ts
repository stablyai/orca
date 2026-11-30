import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  resolveRolloutFlag,
  type RolloutConfig
} from '../../updater/rollout/rollout-flags'

/** Before a writer starts, so the saved kill switch applies from the launch's first write. */
export function loadJournalStoredOutputRollout(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/**
 * Compressed tool-output writes for this launch: on unless the rollout block turned them off. Only
 * the desktop receives that block, so a remote host's store follows its build default.
 */
export function journalStoredOutputWritesForLaunch(config = latestRolloutConfig()): boolean {
  if (!hasAppEnvironment()) {
    return true
  }
  return resolveRolloutFlag('journal-stored-output-writes', {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId: null
  })
}

/** A block received while running moves a running writer too; reads work either way. */
export function watchJournalStoredOutputRollout(
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  let current = initial
  return onRolloutConfigReceived((config: RolloutConfig) => {
    const next = journalStoredOutputWritesForLaunch(config)
    if (next !== current) {
      current = next
      apply(next)
    }
  })
}
