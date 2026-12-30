import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** The pull landed, so this is not a failure, but Git kept the local edits in the stash: not a clean success either. */
export function warnPullAutostashConflict(): void {
  toast.warning(
    translate(
      'auto.components.right.sidebar.SourceControl.pullAutostashConflict',
      "Pulled. Your uncommitted changes didn't reapply cleanly; they're saved in the stash."
    )
  )
}
