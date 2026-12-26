import type { WorktreeLineageWarning } from '#shared/worktree/lineage-types'
import { toast } from 'sonner'
import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'

/** The host's create warning; a held terminal reads in the user's language, naming its distro. */
export function showWorktreeCreateWarningToast(
  warning: string | undefined,
  lineageWarnings: readonly WorktreeLineageWarning[] = []
): void {
  if (warning) {
    toast.warning(localizeWslDistroHoldText(warning))
  }
  for (const diagnostic of lineageWarnings) {
    toast.warning(diagnostic.message)
  }
}
