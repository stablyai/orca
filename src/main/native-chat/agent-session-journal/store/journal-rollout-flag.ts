import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  resolveRolloutFlag,
  type RolloutConfig,
  type RolloutFlagName
} from '../../../updater/rollout/rollout-flags'

/** Before a writer starts, so the saved kill switches apply from the launch's first write. */
export function loadJournalRolloutConfig(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/**
 * Baked-on journal rollout flag for this launch: on unless the rollout block turned it off. Only
 * the desktop receives that block, so a remote host's store follows its build default.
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
