import { translate } from '@/i18n/i18n'
import { localizeProjectLineageMessage } from '#shared/workspace-lineage-policy'
import type { WorktreeLineageWarning } from '#shared/worktree/lineage-types'
import { toast } from 'sonner'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'

/** The host's create warning; a held terminal reads in the user's language, naming its distro. */
export function showWorktreeCreateWarningToast(
  result: Pick<CreateWorktreeResult, 'warning' | 'staleBase'>
): void {
  // The stale base has its own card; hosts repeat it here for clients that only know `warning`.
  const warning = result.staleBase
    ? result.warning?.split(result.staleBase.message).join('').trim()
    : result.warning
  if (warning) {
    toast.warning(localizeWslDistroHoldText(warning))
  }
}

export function showLineageWarnings(warnings: readonly WorktreeLineageWarning[]): void {
  for (const diagnostic of warnings) {
    toast.warning(localizeProjectLineageMessage(diagnostic.message, translate))
  }
}
