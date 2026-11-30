import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../updater/rollout/rollout-flags'

/**
 * Whether this install deletes the old journal once the content proof shows the store holds all of
 * it: off unless the rollout block admits this install's share, so it ramps and stops without a
 * release. Read again right before the delete, so a kill switch received mid-run still holds. Only
 * the desktop receives the block, so a headless host keeps the file.
 */
export function legacyJournalRetirementDeletes(config = latestRolloutConfig()): boolean {
  if (!hasAppEnvironment()) {
    return false
  }
  return resolveRolloutFlag('legacy-journal-delete', {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId: rolloutInstallId()
  })
}
