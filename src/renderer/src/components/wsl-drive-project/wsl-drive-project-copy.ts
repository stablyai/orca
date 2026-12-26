/** Plain-language copy for converting a WSL project on a Windows drive to Windows Git. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslDriveProjectBlocker } from '../../../../shared/wsl-move/wsl-drive-project-types'

export function wslDriveProjectBlockerMessage(
  blocker: WslDriveProjectBlocker,
  t: Translate = translate
): string {
  switch (blocker.kind) {
    case 'not-wsl-runtime':
      return t('wslDriveProject.blocker.notWsl', 'This project already runs Git on Windows.')
    case 'runtime-needs-repair':
      return t(
        'wslDriveProject.blocker.repair',
        'Fix this project’s WSL runtime first: its distro is missing or WSL is not available.'
      )
    case 'not-windows-drive':
      return t(
        'wslDriveProject.blocker.notWindowsDrive',
        'A folder of this project is not on a Windows drive.'
      )
    case 'windows-git-missing':
      return t(
        'wslDriveProject.blocker.gitMissing',
        'Git for Windows is not installed. Install it from git-scm.com, then try again.'
      )
    case 'wsl-authored-worktrees':
      return t(
        'wslDriveProject.blocker.wslWorktrees',
        'WSL Git created these workspaces, and Git for Windows cannot read them: {{paths}}. Choose Repair to point them at Windows paths (git in WSL terminals then can’t use them, as with workspaces Git for Windows creates), remove them, or keep this project on WSL Git.',
        { paths: blocker.paths.join(', ') }
      )
    case 'worktree-links-unreadable':
      return t(
        'wslDriveProject.blocker.worktreeLinksUnreadable',
        'Orca could not read this repository’s worktree records at {{path}}, so it did not convert. Check that the folder is reachable, then try again.',
        { path: blocker.path }
      )
    case 'worktree-folder-in-distro':
      return t(
        'wslDriveProject.blocker.worktreeFolder',
        'New workspaces for this project are set to go inside WSL. Choose a folder on a Windows drive in this project’s settings first.'
      )
  }
}
