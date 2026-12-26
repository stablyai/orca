import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeStatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { normalizeStatusBarUsageWindowOverrides } from '../../../../../shared/status-bar/status-bar-usage-window-preference'

export function hydrateStatusBarUsageWindows(ui: PersistedUIState) {
  return {
    statusBarUsageFormat: normalizeStatusBarUsageFormat(ui.statusBarUsageFormat),
    statusBarUsageWindowOverrides: normalizeStatusBarUsageWindowOverrides(
      ui.statusBarUsageWindowOverrides
    )
  }
}
