import { dirname, relative } from 'node:path'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { journalRetirementDesktop } from './journal-legacy-retirement-desktop'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../updater/rollout/rollout-flags'

const FLAG = 'legacy-journal-delete'

// Neither an install id nor an admitting campaign establishes that this is a local desktop.
export function legacyJournalRetirementDeletes(
  directory: string,
  config = latestRolloutConfig()
): boolean {
  const desktop = journalRetirementDesktop()
  if (!desktop || relative(dirname(desktop.path), directory) !== '') {
    return false
  }
  const installId = rolloutInstallId()
  // Irreversible: an `on` that names no share admits nobody, rather than everyone.
  if (!hasAppEnvironment() || !installId || config?.[FLAG]?.percent === undefined) {
    return false
  }
  return (
    resolveRolloutFlag(FLAG, {
      config,
      appVersion: getAppEnvironment().getVersion(),
      installId
    }) && !isWslGuestProcess()
  )
}
