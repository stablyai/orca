import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  resolveRolloutFlag,
  type RolloutConfig
} from '../../updater/rollout/rollout-flags'

const FLAG = 'journal-text-tail-writes'

/** Before the writer starts, so its first streaming save follows the cached kill switch. */
export function loadJournalTextTailRollout(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/** Appended streamed-text writes default on; an off rollout entry returns to complete payload writes. */
export function journalTextTailWritesForLaunch(config = latestRolloutConfig()): boolean {
  if (!hasAppEnvironment()) {
    return true
  }
  return resolveRolloutFlag(FLAG, {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId: null
  })
}

/** Apply a received kill switch before the writer accepts its next row. */
export function watchJournalTextTailRollout(
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  let current = initial
  return onRolloutConfigReceived((config: RolloutConfig) => {
    const next = journalTextTailWritesForLaunch(config)
    if (next !== current) {
      current = next
      apply(next)
    }
  })
}
