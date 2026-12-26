import { parseWslUncPath, windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { withoutWin32Namespace } from '../../../filesystem/win32-namespaced-project-path'
import type { ProjectMultiMemberWorktreePlan } from './project-worktree-companion-members'

export class TaskFolderMemberFilesystemMismatchError extends Error {
  constructor(
    message: string,
    readonly memberId: string
  ) {
    super(message)
    this.name = 'TaskFolderMemberFilesystemMismatchError'
  }
}

// `orDrive`: a WSL-runtime drive project's Git, which also serves its drive checkouts.
type Filesystem = { distro: string | null; place: string; orDrive?: boolean }

/** A Windows drive (distro null) or a WSL distro, with the place its user knows it by; null when neither. */
function filesystemOf(path: string): Filesystem | null {
  const plain = withoutWin32Namespace(path)
  const distro = parseWslUncPath(plain)?.distro
  if (distro) {
    return { distro: distro.toLowerCase(), place: `WSL (${distro})` }
  }
  // A drive letter mapped into a distro counts as a drive: Git there runs as on any Windows drive.
  return windowsDrivePathToLinux(plain) === null
    ? null
    : { distro: null, place: `${plain[0].toUpperCase()}:` }
}

/** Refuses a TaskFolder whose root and a Git member's source sit on different filesystems (WSL vs a drive, or two distros). */
export function assertTaskFolderGitMembersShareRootFilesystem(
  plan: Pick<ProjectMultiMemberWorktreePlan, 'anchor' | 'companions'> | null,
  // Lazy so a plan with no Windows or WSL source never resolves the root here.
  readTaskRoot: () => string,
  /** The distro the anchor's own Git runs in (a WSL-runtime drive project), which its path doesn't show. */
  anchorWslDistro?: string
): void {
  // A plan without companions creates a plain worktree, which this check doesn't cover.
  if (process.platform !== 'win32' || !plan?.companions.length) {
    return
  }
  let root: Filesystem | null | undefined
  for (const member of [plan.anchor, ...plan.companions]) {
    const pathFilesystem = member.kind === 'git' ? filesystemOf(member.sourcePath) : null
    // Only a drive path can hide its runtime; a WSL path's Git always runs in its own distro.
    const memberFilesystem =
      member === plan.anchor && anchorWslDistro && pathFilesystem?.distro === null
        ? {
            distro: anchorWslDistro.toLowerCase(),
            place: `WSL (${anchorWslDistro})`,
            orDrive: true
          }
        : pathFilesystem
    if (!memberFilesystem) {
      continue
    }
    if (root === undefined) {
      root = filesystemOf(readTaskRoot())
    }
    // Why: the member's add and its later reads run different Gits, and neither follows the other's gitdir.
    if (
      root &&
      root.distro !== memberFilesystem.distro &&
      !(memberFilesystem.orDrive && root.distro === null)
    ) {
      const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
      throw new TaskFolderMemberFilesystemMismatchError(
        translate(
          'newWorkspace.memberOnOtherFilesystem',
          '“{{member}}” is on {{memberPlace}}, but this workspace’s folder is on {{rootPlace}}, where its checkout would not work. Choose a workspace folder on {{memberPlace}} in this project’s settings, or leave “{{member}}” out, then try again.',
          { member: member.displayName, memberPlace: memberFilesystem.place, rootPlace: root.place }
        ),
        member.memberId
      )
    }
  }
}
