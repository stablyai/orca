/** What a worktree "Repair" tells the user; a failure always gets a toast. */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  WslWorktreeRepairBlockedRecord,
  WslWorktreeRepairResult
} from '../../../../shared/wsl-move/wsl-worktree-repair-types'

/** True when the caller should check again: the links may have changed. */
export function reportWslWorktreeRepair(
  result: WslWorktreeRepairResult,
  t: Translate = translate,
  /** The project has left WSL, maybe because its distro is gone. */
  isOnWindows = false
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
  if (result.outcome === 'git-too-old') {
    toast.error(
      result.distro
        ? t(
            'wslMove.repair.gitTooOld',
            'Update Git in {{distro}} to 2.31 or newer (it has {{version}}), then choose Repair again.',
            { distro: result.distro, version: result.version }
          )
        : t(
            'wslMove.repair.windowsGitTooOld',
            'Update Git for Windows to 2.31 or newer (it has {{version}}), then choose Repair again.',
            { version: result.version }
          )
    )
    return false
  }
  if (result.outcome === 'other-host') {
    toast.error(t('wslMove.repair.blockedTitle', 'Repair changed nothing'), {
      description: t(
        'wslMove.repair.otherHost',
        'Repair works only for projects on this computer. This project is linked to another host.'
      )
    })
    return false
  }
  if (result.outcome === 'records-unreadable') {
    toast.error(
      t(
        'wslMove.repair.recordsUnreadable',
        'Orca could not read this repository’s worktree records at {{path}}. Check that the folder is reachable, then choose Repair again.',
        { path: result.path }
      )
    )
    return false
  }
  if (result.outcome === 'failed') {
    console.warn('[wsl-worktree-repair] failed:', result.detail)
    reportWslWorktreeRepairThrew(t)
    return false
  }
  if (result.outcome === 'blocked') {
    toast.error(t('wslMove.repair.blockedTitle', 'Repair changed nothing'), {
      description: wslWorktreeRepairBlockedMessage(result, t),
      duration: 20_000
    })
    return false
  }
  const skipped = result.skipped?.length
    ? {
        description: isOnWindows
          ? t(
              'wslMove.repair.skippedOnWindows',
              'Repair left these alone. They are inside WSL, or on a drive WSL had under another path: {{paths}}',
              { paths: result.skipped.join(', ') }
            )
          : t(
              'wslMove.repair.skipped',
              'Repair left these alone, because they are inside WSL: {{paths}}',
              { paths: result.skipped.join(', ') }
            )
      }
    : undefined
  const partial = result.remaining?.length
    ? t(
        'wslMove.repair.partial',
        'Some worktree links were repaired, but these weren’t: {{paths}}. Choose Repair again.',
        { paths: result.remaining.join(', ') }
      )
    : null
  if (result.notRepaired?.length) {
    const others =
      result.repaired > 0
        ? t('wslMove.repair.doneExceptSome', 'Some worktree links were repaired')
        : t('wslMove.repair.blockedTitle', 'Repair changed nothing')
    toast.warning(partial ?? others, {
      description: [notRepairedMessage(result.notRepaired, t), skipped?.description]
        .filter(Boolean)
        .join(' '),
      duration: 20_000
    })
    return true
  }
  if (partial) {
    toast.warning(partial, skipped)
    return true
  }
  if (result.repaired > 0) {
    toast.success(t('wslMove.repair.done', 'Worktree links repaired.'), skipped)
  } else if (skipped) {
    toast.warning(t('wslMove.repair.blockedTitle', 'Repair changed nothing'), skipped)
  }
  return true
}

function blockedRecordLine(record: WslWorktreeRepairBlockedRecord, t: Translate): string {
  switch (record.reason) {
    case 'missing':
      return t('wslMove.repair.blockedMissing', '{{path}} (its folder is gone)', record)
    case 'unreadable':
      return t(
        'wslMove.repair.blockedUnreadable',
        '{{path}} (Orca can’t access its folder)',
        record
      )
    case 'out-of-reach':
      return t('wslMove.repair.blockedOutOfReach', '{{path}} (this Git can’t reach it)', record)
    case 'other-repo':
      return t(
        'wslMove.repair.blockedOtherRepo',
        '{{path}} (its folder now holds another repository’s worktree)',
        record
      )
  }
}

/** Names each record; a drive that is back is the only thing the user can fix. */
function notRepairedMessage(
  records: readonly WslWorktreeRepairBlockedRecord[],
  t: Translate
): string {
  const list = records.map((record) => blockedRecordLine(record, t)).join('; ')
  return records.some(({ reason }) => reason === 'unreadable')
    ? t(
        'wslMove.repair.notRepairedUnreadable',
        'These couldn’t be repaired: {{list}}. For a folder Orca can’t access, connect its drive or check its permissions, then choose Repair again.',
        { list }
      )
    : t('wslMove.repair.notRepaired', 'These couldn’t be repaired: {{list}}.', { list })
}

/**
 * Why Repair touched nothing, naming each record. The way out is removing that one worktree with
 * the Git that made it, never a blanket prune, which drops live worktrees' records too.
 */
export function wslWorktreeRepairBlockedMessage(
  result: Extract<WslWorktreeRepairResult, { outcome: 'blocked' }>,
  t: Translate = translate
): string {
  const list = result.records.map((record) => blockedRecordLine(record, t)).join('; ')
  return result.createdBy === 'git-for-windows'
    ? t(
        'wslMove.repair.blockedWindowsGit',
        'Every worktree must be repairable, and these aren’t: {{list}}. For one whose folder is gone, run git worktree remove --force followed by its path in the project with Git for Windows; for any other, check git worktree list there. Then choose Repair again.',
        { list }
      )
    : t(
        'wslMove.repair.blockedWslGit',
        'Every worktree must be repairable, and these aren’t: {{list}}. For one whose folder is gone, run git worktree remove --force followed by its path in the project from WSL; for any other, check git worktree list there. Then choose Repair again.',
        { list }
      )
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
