import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'

export function isSystemCodexSelection(
  settings: Parameters<typeof normalizeCodexRuntimeSelection>[0],
  customHomeOverride: boolean
): boolean {
  return normalizeCodexRuntimeSelection(settings).host === null && !customHomeOverride
}
