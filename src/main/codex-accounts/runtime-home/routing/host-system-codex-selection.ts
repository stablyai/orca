import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'

export function hostSystemCodexSelectionActive(
  settings: Parameters<typeof normalizeCodexRuntimeSelection>[0]
): boolean {
  return (
    normalizeCodexRuntimeSelection(settings).host === null && !hasCustomCodexHomeOverrideForLaunch()
  )
}
