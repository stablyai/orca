/** Why a project of the distro is listed under "Not moving", in the move dialog's words. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslMoveRefusedProject } from '../../../../shared/wsl-move/wsl-move-driver-types'

const NAMED_WORKSPACES = 3

export function wslMoveScopeRefusalReason(
  refused: Pick<WslMoveRefusedProject, 'reason' | 'outsideWorkspaces'>,
  t: Translate = translate
): string {
  switch (refused.reason) {
    case 'windows-drive':
      return t(
        'wslMove.scopeRefused.windowsDrive',
        'Its folder is on a Windows drive, so it stays on this computer.'
      )
    case 'mixed-locations':
      return t(
        'wslMove.scopeRefused.mixedLocations',
        'Some of its folders are outside this distro, so it stays on this computer.'
      )
    case 'not-local':
      return t('wslMove.scopeRefused.notLocal', 'It already runs on another host.')
    case 'windows-git-worktrees':
      return t(
        'wslMove.scopeRefused.windowsGitWorktrees',
        'Git for Windows recorded some of its worktrees, and Git on the WSL host can’t use those records. Choose Repair to point them at Linux paths; it names any worktree it can’t repair.'
      )
    case 'windows-git-dir':
      return t(
        'wslMove.scopeRefused.windowsGitDir',
        'Its Git folder is linked by a Windows path (a worktree or a separate Git folder Git for Windows set up), which Git on the WSL host can’t follow. If it is a worktree, run git worktree repair followed by its folder from its main project in WSL. For a separate Git folder, change the path in its .git file to a Linux path. Then check again.'
      )
    case 'git-unreadable':
      return t(
        'wslMove.scopeRefused.gitUnreadable',
        'Orca couldn’t read its Git details in time to check them, so it stays on this computer. Check again in a moment.'
      )
    case 'mapped-drive-unverifiable':
      return t(
        'wslMove.scopeRefused.mappedDriveUnverifiable',
        'Orca couldn’t check where its drive letter points just now. Open the drive in File Explorer so Windows reconnects it, then choose Check again.'
      )
    case 'host-path-conflict':
      return t(
        'wslMove.scopeRefused.hostPathConflict',
        'Its folder is already a different project on the WSL host, so it stays on this computer. Remove one of them, then Check again.'
      )
    case 'move-path-duplicate':
      return t(
        'wslMove.scopeRefused.movePathDuplicate',
        'Another project in this move uses the same folder, so it stays on this computer. Remove one of them, then Check again.'
      )
    case 'saved-state-blocked':
      return t(
        'wslMove.scopeRefused.savedStateBlocked',
        'Orca can’t move some of its saved data yet, so it stays on this computer.'
      )
    case 'shared-automation-blocked':
      return t(
        'wslMove.scopeRefused.sharedAutomationBlocked',
        'It shares an automation with another project, and Orca can’t move some of their saved data yet, so they stay on this computer.'
      )
    case 'saved-state-clash':
      return t(
        'wslMove.scopeRefused.savedStateClash',
        'Its saved data clashes with another project in this move, so it stays on this computer.'
      )
    case 'outside-workspace-tabs':
      return outsideWorkspaceTabsReason(refused.outsideWorkspaces ?? [], t)
    default:
      return t('wslMove.scopeRefused.other', 'It cannot move.')
  }
}

function outsideWorkspaceTabsReason(workspaces: readonly string[], t: Translate): string {
  const paths = workspaces.slice(0, NAMED_WORKSPACES).join(', ')
  const more = workspaces.length - NAMED_WORKSPACES
  // No drive in WSL reaches another share under the name these were saved with.
  if (workspaces.some((path) => /^[\\/]{2}/.test(path))) {
    return more > 0
      ? t(
          'wslMove.scopeRefused.outsideShareTabsMore',
          'It has open tabs in folders the WSL host can’t open ({{paths}} and {{more}} more). Close the terminals, files and browser tabs in those workspaces, then Check again. Chats can stay open.',
          { paths, more }
        )
      : t(
          'wslMove.scopeRefused.outsideShareTabs',
          'It has open tabs in a folder the WSL host can’t open ({{paths}}). Close the terminals, files and browser tabs there, then Check again. Chats can stay open.',
          { paths }
        )
  }
  return more > 0
    ? t(
        'wslMove.scopeRefused.outsideWorkspaceTabsMore',
        'It has open tabs in folders this distro can’t reach ({{paths}} and {{more}} more). Mount their drives in WSL, or close the terminals, files and browser tabs in those workspaces, then Check again. Chats can stay open.',
        { paths, more }
      )
    : t(
        'wslMove.scopeRefused.outsideWorkspaceTabs',
        'It has open tabs in a folder this distro can’t reach ({{paths}}). Mount its drive in WSL, or close the terminals, files and browser tabs there, then Check again. Chats can stay open.',
        { paths }
      )
}

/** Refusals the move dialog offers "Repair" for: the WSL host's Git can rewrite those links. */
export function wslMoveRefusalRepairable(reason: string): boolean {
  return reason === 'windows-git-worktrees'
}

/** Opens the move dialog where Move would, for a project its "Not moving" list explains. */
export function wslMoveSeeWhyNotLabel(t: Translate = translate): string {
  return t('wslMove.entry.seeWhyNot', 'See why it can’t move…')
}
