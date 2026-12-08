/** What a worktree "Repair" tells the user; a failure always gets a toast. */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslWorktreeRepairResult } from '../../../../shared/wsl-move/wsl-worktree-repair-types'

/** True when the caller should check again: the links may have changed. */
export function reportWslWorktreeRepair(
  result: WslWorktreeRepairResult,
  t: Translate = translate
): boolean {
  if (result.outcome === 'distro-stopped') {
    // The same words the chat and terminal Start offers use; Repair itself never starts it.
    toast.error(
      t('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', {
        distro: result.distro
      }),
      {
        description: t('wslMove.repair.startFirst', 'Start it, then choose Repair again.')
      }
    )
    return false
  }
  if (result.outcome === 'failed') {
    console.warn('[wsl-worktree-repair] failed:', result.detail)
    reportWslWorktreeRepairThrew(t)
    return false
  }
  if (result.left > 0) {
    toast.info(
      t(
        'wslMove.repair.left',
        'Repair left {{n}} worktree records as they were: their folders are gone or out of its reach. Nothing was deleted.',
        { n: result.left }
      )
    )
  } else if (result.repaired > 0) {
    toast.success(t('wslMove.repair.done', 'Worktree links repaired.'))
  }
  return true
}

export function reportWslWorktreeRepairThrew(t: Translate = translate): void {
  toast.error(
    t(
      'wslMove.repair.failed',
      'Orca couldn’t repair these worktrees. Nothing was deleted. Check them with git worktree list, then try again.'
    )
  )
}

/** One Repair click: marks the row busy until the repair (and its check again) settles. */
export async function runWslWorktreeRepairClick(
  repoId: string,
  setRepairing: (repoId: string | null) => void,
  onRepair: ((repoId: string) => Promise<void>) | undefined
): Promise<void> {
  setRepairing(repoId)
  try {
    await onRepair?.(repoId)
  } finally {
    setRepairing(null)
  }
}
