import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../updater/rollout/rollout-flags'

const FLAG = 'legacy-journal-delete'

/**
 * Whether this install deletes the old journal once the content proof shows the store holds all of
 * it: off unless the rollout block admits this install's share, so it ramps and stops without a
 * release. Read again right before the delete, so a kill switch received mid-run still holds. Only
 * the desktop's main process polls the block and has the install id, so a headless host keeps the file.
 */
export function legacyJournalRetirementDeletes(config = latestRolloutConfig()): boolean {
  const installId = rolloutInstallId()
  // Irreversible: an `on` that names no share admits nobody, rather than everyone.
  if (!hasAppEnvironment() || !installId || config?.[FLAG]?.percent === undefined) {
    return false
  }
  return resolveRolloutFlag(FLAG, {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId
  })
}
