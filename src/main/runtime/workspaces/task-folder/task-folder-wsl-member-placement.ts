import { parseWslUncPath, windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { withoutWin32Namespace } from '../../repositories/win32-namespaced-project-path'
import type { ProjectMultiMemberWorktreePlan } from './project-worktree-companion-members'

export class TaskFolderWslMemberOnWindowsDriveError extends Error {
  constructor(
    message: string,
    readonly memberId: string
  ) {
    super(message)
    this.name = 'TaskFolderWslMemberOnWindowsDriveError'
  }
}

/** Refuses a TaskFolder whose root is on a Windows drive when a Git member lives in WSL. */
export function assertNoWslGitMemberUnderWindowsDriveRoot(
  plan: Pick<ProjectMultiMemberWorktreePlan, 'anchor' | 'companions'>,
  // Lazy so non-WSL projects never resolve the root here.
  readTaskRoot: () => string
): void {
  if (process.platform !== 'win32') {
    return
  }
  for (const member of [plan.anchor, ...plan.companions]) {
    const source = member.kind === 'git' ? parseWslUncPath(member.sourcePath) : null
    // Why: WSL Git writes a Linux gitdir that the Windows Git later used on drive checkouts cannot follow.
    if (source && windowsDrivePathToLinux(withoutWin32Namespace(readTaskRoot())) !== null) {
      const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
      throw new TaskFolderWslMemberOnWindowsDriveError(
        translate(
          'newWorkspace.wslMemberOnWindowsDrive',
          '“{{member}}” is in WSL ({{distro}}), but this workspace’s folder is on a Windows drive, where its checkout would not work. Choose a workspace folder inside {{distro}} in this project’s settings, or leave “{{member}}” out, then try again.',
          { member: member.displayName, distro: source.distro }
        ),
        member.memberId
      )
    }
  }
}
