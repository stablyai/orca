import { pluginCommandUnavailableReason } from '@/components/plugins/page/plugin-contribution-action-availability'
import type { Translate } from '@/i18n/use-translate'

/** Why a control that shows a panel cannot act now, or null when it can: a tab opens in a
 *  workspace and the sidebar paints over one, so with none open there is nowhere to show it. */
export function pluginPanelLauncherUnavailableReason(
  panel: unknown,
  activeWorktreeId: string | null,
  t?: Translate
): string | null {
  // Why the command's wording: it is the same condition, and people already read it there.
  return panel
    ? pluginCommandUnavailableReason({ context: 'workspace' }, activeWorktreeId, t)
    : null
}
