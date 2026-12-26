/** Plain-language copy for why a UNC Windows-drive project can't be converted right now. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { wslUncDrivePathToWindows } from '../../../../shared/file-access/wsl-paths'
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
        blocker.kind === 'worktree-links-unreadable' ||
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
        ...(result.blockers.some((blocker) => blocker.chats)
          ? [
              translate(
                'wslDriveUnc.chatsBusy',
                'Some chats in this project are working. Let them finish or stop them, then try again.'
              )
            ]
          : []),
        ...(result.blockers.every((blocker) => blocker.chats)
          ? []
          : [
              translate(
                'wslDriveUnc.terminalsBusy',
                'Some terminals in this project are busy. Let them finish or close them, then try again.'
              )
            ])
      ]
    case 'pause-failed':
      return [
        translate(
          'wslDriveUnc.pauseFailed',
          'Orca could not pause this project’s terminals, so nothing changed.'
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
        'Orca couldn’t read these workspace folders: {{paths}}. Check that their drive is available, then try again.',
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
  // A project converts as one, so the refused repo may not be the one the user picked.
  const refusedPath = blocker.kind === 'not-convertible' && context.repoPath?.(blocker.id)
  const path = (refusedPath && wslUncDrivePathToWindows(refusedPath, context.distro)) || drivePath
  return (
    (context.offline ? offlineBlockerMessage(blocker, path, context) : null) ??
    blockerMessage(blocker, path, context.distro)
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
      'WSL Git created these workspaces outside a Windows drive, so Git for Windows can’t use them: {{paths}}. You can remove this project from Orca. Your files stay where they are.',
      { paths: blocker.paths.join(', ') }
    )
  }
  if (blocker.kind === 'state-conflict' && blocker.cause === 'project-split') {
    if (blocker.repoIds?.length) {
      // Paths, not names: a clone usually shares the project's name.
      const paths = blocker.repoIds.map((id) => repoPath?.(id) ?? id).join(', ')
      return translate(
        'wslDriveUnc.offline.projectSplitNamed',
        'Orca can’t open this whole project at {{drivePath}}. It also holds {{paths}}, which Orca doesn’t open through {{distro}}. Remove what’s listed from Orca first to open the rest at {{drivePath}}, or remove this project. Your files stay where they are.',
        { paths, distro, drivePath }
      )
    }
    return translate(
      'wslDriveUnc.offline.projectSplit',
      'This project also holds another repository Orca can’t open at {{drivePath}} together with it. You can remove the project from Orca. Your files stay where they are.',
      { drivePath }
    )
  }
  if (blocker.kind !== 'not-convertible') {
    return null
  }
  if (blocker.reason === 'mixed-locations') {
    return translate(
      'wslDriveUnc.offline.mixed',
      'Some of this project’s folders are inside WSL, not on a Windows drive, so Orca can’t open it at {{drivePath}}. You can remove it from Orca. Your files stay where they are.',
      { drivePath }
    )
  }
  return blocker.reason === 'not-windows-drive-mount'
    ? translate(
        'wslDriveUnc.offline.notDriveMount',
        'In {{distro}}, this folder isn’t mounted from {{drivePath}}, so Orca can’t open it there. You can remove it from Orca. Your files stay where they are.',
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
        'Orca couldn’t read the drives {{distro}} mounts, so nothing changed. Try again.',
        { distro }
      )
    case 'conversion-pending':
      return translate(
        'wslDriveUnc.blocker.pending',
        'Orca is already converting a project. It finishes when Orca restarts.'
      )
    case 'windows-git-missing':
    case 'worktree-links-unreadable':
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
          'Orca saved different details for this folder under both its WSL path and {{drivePath}}, so nothing changed.',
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
        'Orca found saved state for this project it can’t convert safely, so nothing changed.'
      )
    case 'not-convertible':
      switch (blocker.reason) {
        case 'duplicate-windows-project':
          return translate(
            'wslDriveUnc.blocker.duplicate',
            '{{drivePath}} is already a project in Orca.',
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
            'This project shares folders with a project Orca can’t convert, so they would split.'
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
