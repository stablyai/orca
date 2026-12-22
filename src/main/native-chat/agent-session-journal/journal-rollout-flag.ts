import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  resolveRolloutFlag,
  type RolloutConfig,
  type RolloutFlagName
} from '../../updater/rollout/rollout-flags'

/** Before a writer starts, so the saved kill switches apply from the launch's first write. */
export function loadJournalRolloutConfig(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/**
 * Baked-on rollout flag as of this call: on unless the newest block this process holds turned it
 * off. Only the packaged Electron app polls for blocks; other hosts use one saved in their profile.
 */
export function journalRolloutFlagForLaunch(
  flag: RolloutFlagName,
  config = latestRolloutConfig()
): boolean {
  if (!hasAppEnvironment()) {
    return true
  }
  return resolveRolloutFlag(flag, {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId: null
  })
}

/** A block received while running moves a running writer too; reads work either way. */
export function watchJournalRolloutFlag(
  flag: RolloutFlagName,
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  let current = initial
  return onRolloutConfigReceived((config: RolloutConfig) => {
    const next = journalRolloutFlagForLaunch(flag, config)
    if (next !== current) {
      current = next
      apply(next)
    }
  })
}
