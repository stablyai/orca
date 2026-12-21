/** Plain-language copy for why a UNC Windows-drive project can't be converted right now. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslWorktreeRepairBlockedRecord } from '../../../../shared/wsl-move/wsl-worktree-repair-types'
import type {
  WslDriveUncConversionBlocker,
  WslDriveUncConversionResult
} from '../../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'

export type WslDriveUncConversionProblem = Exclude<
  WslDriveUncConversionResult,
  { outcome: 'restarting' | 'confirm-worktree-links' }
>

/** `offline`: the project is offline, so only Remove (and a retry) can follow; never "keep using WSL". */
export type WslDriveUncCopyContext = {
  distro: string
  offline: boolean
  /** This computer's path of a repo; the id when it's gone. */
  repoPath?: (repoId: string) => string
}

/** Before converting: these WSL Git worktrees get Windows-path records, as Repair words it. */
export function wslDriveUncWorktreeLinksMessage(paths: readonly string[], t: Translate): string {
  return t(
    'wslDriveUnc.worktreeLinks',
    'WSL Git created these workspaces: {{paths}}. Converting points them at Windows paths, so git in WSL terminals then can’t use them, as with workspaces Git for Windows creates, and may prune them.',
    { paths: paths.join(', ') }
  )
}

/** Whether trying again may succeed without the user removing anything. */
export function wslDriveUncConversionRetryable(result: WslDriveUncConversionProblem): boolean {
  return (
    result.outcome !== 'refused' ||
    result.blockers.every(
      (blocker) =>
        blocker.kind === 'drive-mounts-unreadable' ||
        blocker.kind === 'windows-git-missing' ||
        // Stale or unreadable worktree records are fixed from Windows, then retried.
        (blocker.kind === 'wsl-authored-worktrees' &&
          !!blocker.records?.length &&
          blocker.records.every((record) => record.reason !== 'out-of-reach'))
    )
  )
}

export function wslDriveUncConversionMessages(
  result: WslDriveUncConversionProblem,
  drivePath: string,
  context: WslDriveUncCopyContext
): string[] {
  switch (result.outcome) {
    case 'refused':
      return result.blockers.flatMap((blocker) => refusalMessages(blocker, drivePath, context))
    case 'terminals-blocked':
      return [
        translate(
          'wslDriveUnc.terminalsBusy',
          'Some terminals in this project are busy. Let them finish or close them, then try again.'
        )
      ]
    case 'pause-failed':
      return [
        translate(
          'wslDriveUnc.pauseFailed',
          'Quibo could not pause this project’s terminals, so nothing changed.'
        )
      ]
  }
}

function refusalMessages(
  blocker: WslDriveUncConversionBlocker,
  drivePath: string,
  context: WslDriveUncCopyContext
): string[] {
  if (blocker.kind !== 'wsl-authored-worktrees' || !blocker.records?.length) {
    return [singleMessage(blocker, drivePath, context)]
  }
  const pathsFor = (reason: WslWorktreeRepairBlockedRecord['reason']): string[] =>
    (blocker.records ?? [])
      .filter((record) => record.reason === reason)
      .map((record) => record.path)
  const messages: string[] = []
  const unreadable = pathsFor('unreadable').join(', ')
  if (unreadable) {
    messages.push(
      translate(
        'wslDriveUnc.worktrees.unreadable',
        'Quibo couldn’t read these workspace folders: {{paths}}. Check that their drive is available, then try again.',
        { paths: unreadable }
      )
    )
  }
  const otherRepo = pathsFor('other-repo').join(', ')
  if (otherRepo) {
    messages.push(
      translate(
        'wslDriveUnc.worktrees.otherRepo',
        'These workspace folders now belong to another repository: {{paths}}. Fix or remove them with git in a WSL terminal, then try again.',
        { paths: otherRepo }
      )
    )
  }
  const outOfReach = pathsFor('out-of-reach')
  return outOfReach.length > 0
    ? [...messages, singleMessage({ ...blocker, paths: outOfReach }, drivePath, context)]
    : messages
}

function singleMessage(
  blocker: WslDriveUncConversionBlocker,
  drivePath: string,
  context: WslDriveUncCopyContext
): string {
  return (
    (context.offline ? offlineBlockerMessage(blocker, drivePath, context) : null) ??
    blockerMessage(blocker, drivePath, context.distro)
  )
}

/** Offline wording where the usual copy offers a step that needs WSL; null keeps the usual copy. */
function offlineBlockerMessage(
  blocker: WslDriveUncConversionBlocker,
  drivePath: string,
  { distro, repoPath }: WslDriveUncCopyContext
): string | null {
  if (blocker.kind === 'wsl-authored-worktrees') {
    return translate(
      'wslDriveUnc.offline.wslWorktrees',
      'WSL Git created these workspaces outside a Windows drive, so Git for Windows can’t use them: {{paths}}. You can remove this project from Quibo. Your files stay where they are.',
      { paths: blocker.paths.join(', ') }
    )
  }
  if (blocker.kind === 'state-conflict' && blocker.cause === 'project-split') {
    if (blocker.repoIds?.length) {
      // Paths, not names: a clone usually shares the project's name.
      const paths = blocker.repoIds.map((id) => repoPath?.(id) ?? id).join(', ')
      return translate(
        'wslDriveUnc.offline.projectSplitNamed',
        'Quibo can’t open this whole project at {{drivePath}}. It also holds {{paths}}, which Quibo doesn’t open through {{distro}}. Remove what’s listed from Quibo first to open the rest at {{drivePath}}, or remove this project. Your files stay where they are.',
        { paths, distro, drivePath }
      )
    }
    return translate(
      'wslDriveUnc.offline.projectSplit',
      'This project also holds another repository Quibo can’t open at {{drivePath}} together with it. You can remove the project from Quibo. Your files stay where they are.',
      { drivePath }
    )
  }
  if (blocker.kind !== 'not-convertible') {
    return null
  }
  if (blocker.reason === 'mixed-locations') {
    return translate(
      'wslDriveUnc.offline.mixed',
      'Some of this project’s folders are inside WSL, not on a Windows drive, so Quibo can’t open it at {{drivePath}}. You can remove it from Quibo. Your files stay where they are.',
      { drivePath }
    )
  }
  return blocker.reason === 'not-windows-drive-mount'
    ? translate(
        'wslDriveUnc.offline.notDriveMount',
        'In {{distro}}, this folder isn’t mounted from {{drivePath}}, so Quibo can’t open it there. You can remove it from Quibo. Your files stay where they are.',
        { distro, drivePath }
      )
    : null
}

function blockerMessage(
  blocker: WslDriveUncConversionBlocker,
  drivePath: string,
  distro: string
): string {
  switch (blocker.kind) {
    case 'drive-mounts-unreadable':
      return translate(
        'wslDriveUnc.blocker.mountsUnreadable',
        'Quibo couldn’t read the drives {{distro}} mounts, so nothing changed. Try again.',
        { distro }
      )
    case 'conversion-pending':
      return translate(
        'wslDriveUnc.blocker.pending',
        'Quibo is already converting a project. It finishes when Quibo restarts.'
      )
    case 'windows-git-missing':
      return wslDriveProjectBlockerMessage(blocker)
    case 'wsl-authored-worktrees':
      // No Repair here: worktree repair only takes a repo opened at its drive path, not a UNC one.
      return translate(
        'wslDriveUnc.blocker.wslWorktrees',
        'WSL Git created these workspaces, and Git for Windows cannot read them: {{paths}}. Remove them, or keep opening this project through WSL.',
        { paths: blocker.paths.join(', ') }
      )
    case 'state-conflict':
      if (blocker.cause === 'differing-saved-data') {
        return translate(
          'wslDriveUnc.blocker.differingState',
          'Quibo saved different details for this folder under both its WSL path and {{drivePath}}, so nothing changed.',
          { drivePath }
        )
      }
      if (blocker.cause === 'project-split') {
        return translate(
          'wslDriveUnc.blocker.projectSplit',
          'This project also holds a repository that isn’t converting, so nothing changed.'
        )
      }
      return translate(
        'wslDriveUnc.blocker.state',
        'Quibo found saved state for this project it can’t convert safely, so nothing changed.'
      )
    case 'not-convertible':
      switch (blocker.reason) {
        case 'duplicate-windows-project':
          return translate(
            'wslDriveUnc.blocker.duplicate',
            '{{drivePath}} is already a project in Quibo.',
            { drivePath }
          )
        case 'mixed-locations':
          return translate(
            'wslDriveUnc.blocker.mixed',
            'Some of this project’s folders are inside WSL, not on a Windows drive.'
          )
        case 'not-windows-drive-mount':
          return translate(
            'wslDriveUnc.blocker.notDriveMount',
            'In this distro, that folder isn’t {{drivePath}}: it isn’t mounted from that Windows drive.',
            { drivePath }
          )
        case 'overlaps-refused-project':
          return translate(
            'wslDriveUnc.blocker.overlap',
            'This project shares folders with a project Quibo can’t convert, so they would split.'
          )
        case 'not-local':
        case 'not-in-scope':
          return translate(
            'wslDriveUnc.blocker.notConvertible',
            'This project isn’t on a Windows drive on this computer.'
          )
      }
  }
}
