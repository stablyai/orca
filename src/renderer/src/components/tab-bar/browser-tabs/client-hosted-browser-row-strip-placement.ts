import { firstMainGroupId } from '../../../../../shared/floating-tab-group'
/** Assign paired-client rows to the first main group so they appear once and never follow focus between strips. */
export function resolveClientHostedBrowserRowStripGroupId(
  groups: readonly { id: string; floating?: true }[]
): string | null {
  return firstMainGroupId(groups)
}
