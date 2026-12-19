import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import { normalizeStatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import type { UISlice } from './ui-slice-contract'

/** The status bar usage row's saved display choices, read back on hydration. */
export function hydrateStatusBarUsagePreferences(
  ui: PersistedUIState
): Pick<
  UISlice,
  | 'usagePercentageDisplay'
  | 'statusBarUsageMode'
  | 'statusBarUsageUnitLabelHidden'
  | 'usageMachine'
  | 'statusBarUsageFormat'
> {
  return {
    usagePercentageDisplay: normalizeUsagePercentageDisplay(ui.usagePercentageDisplay),
    statusBarUsageMode: normalizeStatusBarUsageMode(ui.statusBarUsageMode),
    statusBarUsageUnitLabelHidden: ui.statusBarUsageUnitLabelHidden === true,
    usageMachine: normalizeUsageMachine(ui.usageMachine),
    statusBarUsageFormat: normalizeStatusBarUsageFormat(ui.statusBarUsageFormat)
  }
}
