/** Why a workspace can't leave its distro yet, and why a confirmed move changed nothing. */
import type { Translate } from '@/i18n/use-translate'
import type {
  DistroWorktreeMoveBlocker,
  DistroWorktreeMoveResult
} from '../../../../shared/wsl-move/distro-worktree-move-types'
import { wslMoveBlockerTitle } from '../wsl-move/wsl-move-blocker-copy'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'

export function worktreeMoveBlockerMessage(
  blocker: DistroWorktreeMoveBlocker,
  t: Translate
): string {
  switch (blocker.kind) {
    case 'uncommitted-changes':
      return t(
        'wslDriveWorktreeMove.blocker.uncommittedChanges',
        'Has uncommitted changes. Commit or stash them first.'
      )
    case 'operation-in-progress':
      return t(
        'wslDriveWorktreeMove.blocker.operationInProgress',
        'A {{operation}} is in progress. Finish or cancel it first.',
        { operation: blocker.operation }
      )
    case 'hidden-changes':
      return t(
        'wslDriveWorktreeMove.blocker.hiddenChanges',
        'Git is told to ignore changes to {{path}}, so Orca can’t tell whether it changed.',
        { path: blocker.path }
      )
    case 'unsaved-commits':
      return t(
        'wslDriveWorktreeMove.blocker.unsavedCommits',
        'Its latest commit is on no branch. Create a branch for it first.'
      )
    case 'no-commit':
      return t('wslDriveWorktreeMove.blocker.noCommit', 'Has no commit yet.')
    case 'locked':
      return t(
        'wslDriveWorktreeMove.blocker.locked',
        'Locked with git worktree lock. Unlock it first.'
      )
    case 'worktree-inside':
      return t(
        'wslDriveWorktreeMove.blocker.worktreeInside',
        'Another workspace is inside its folder: {{path}}.',
        { path: blocker.path }
      )
    case 'folder-missing':
      return t('wslDriveWorktreeMove.blocker.folderMissing', 'Its folder is gone.')
    case 'folder-unreadable':
      return t('wslDriveWorktreeMove.blocker.folderUnreadable', 'Orca couldn’t read its folder.')
    case 'other-repo':
      return t(
        'wslDriveWorktreeMove.blocker.otherRepo',
        'Its folder belongs to another repository.'
      )
    case 'submodules':
      return t(
        'wslDriveWorktreeMove.blocker.submodules',
        'Uses submodules, which Orca can’t move yet. Remove this workspace to go on.'
      )
    case 'lfs':
      return t(
        'wslDriveWorktreeMove.blocker.lfs',
        'Uses Git LFS, which Orca can’t move yet. Remove this workspace to go on.'
      )
    case 'content-filter':
      return t(
        'wslDriveWorktreeMove.blocker.contentFilter',
        'Uses a Git content filter, which Orca can’t move yet. Remove this workspace to go on.'
      )
    case 'sparse-checkout':
      return t(
        'wslDriveWorktreeMove.blocker.sparseCheckout',
        'Uses sparse checkout, which Orca can’t move yet. Remove this workspace to go on.'
      )
    case 'worktree-config':
      return t(
        'wslDriveWorktreeMove.blocker.worktreeConfig',
        'Has its own Git settings, which Orca can’t move yet. Remove this workspace to go on.'
      )
    case 'name-not-allowed':
      return t(
        'wslDriveWorktreeMove.blocker.nameNotAllowed',
        'Windows doesn’t allow this file name: {{path}}.',
        { path: blocker.path }
      )
    case 'names-differ-by-case':
      return t(
        'wslDriveWorktreeMove.blocker.namesDifferByCase',
        'Windows can’t keep both {{first}} and {{second}}: only upper and lower case differ.',
        { first: blocker.paths[0], second: blocker.paths[1] }
      )
    case 'symlinks':
      return t(
        'wslDriveWorktreeMove.blocker.symlinks',
        'Git for Windows can’t create symbolic links on this computer: {{path}}.',
        { path: blocker.path }
      )
    case 'executable-file':
      return t(
        'wslDriveWorktreeMove.blocker.executableFile',
        '{{path}} is marked executable. Windows can’t keep that, so Git would show it as changed. To move it anyway, turn off core.fileMode in this repository, then check again.',
        { path: blocker.path }
      )
    case 'path-too-long':
      return t(
        'wslDriveWorktreeMove.blocker.pathTooLong',
        'The new path would be too long for Windows: {{path}}.',
        { path: blocker.path }
      )
    case 'target-not-on-windows-drive':
      return t(
        'wslDriveWorktreeMove.blocker.targetNotOnDrive',
        'New workspaces of this project don’t go to a Windows drive. Change the folder in project settings first.'
      )
    case 'no-free-folder':
      return t(
        'wslDriveWorktreeMove.blocker.noFreeFolder',
        'Orca found no free folder name for it.'
      )
    case 'check-failed':
      return t('wslDriveWorktreeMove.blocker.checkFailed', 'Orca couldn’t finish checking it.')
  }
}

export function closeChatsFirst(names: readonly (string | null)[], t: Translate): string {
  return t('wslDriveWorktreeMove.closeChatsFirst', 'Close these chats first: {{names}}.', {
    names: names.map((name) => chatName(name, t)).join(', ')
  })
}

export const chatName = (name: string | null, t: Translate): string =>
  name || t('wslDriveWorktreeMove.untitledChat', 'Untitled chat')

/** What to say after a click that moved nothing; null when a new check says it all. */
export function worktreeMoveProblem(
  result: DistroWorktreeMoveResult,
  t: Translate
): string[] | null {
  switch (result.outcome) {
    case 'changed':
      return [
        t(
          'wslDriveWorktreeMove.result.changed',
          'Something changed since the check, so nothing was moved.'
        )
      ]
    case 'agents-open':
      return [
        result.openChats.length > 0
          ? closeChatsFirst(result.openChats, t)
          : t(
              'wslDriveWorktreeMove.result.agentOpen',
              'An agent is running or asleep in one of these workspaces. Close it first.'
            ),
        nothingMoved(t)
      ]
    case 'terminals-blocked':
      return [...result.blockers.map((blocker) => wslMoveBlockerTitle(blocker, t)), nothingMoved(t)]
    case 'pause-failed':
      return [
        t(
          'wslDriveWorktreeMove.result.pauseFailed',
          'Orca couldn’t close the terminals, so nothing was moved.'
        )
      ]
    case 'saved-data-conflict':
      return [
        t(
          'wslDriveWorktreeMove.result.savedDataConflict',
          'Orca has different saved data for the old and the new folder of {{path}}, so nothing was moved.',
          { path: result.detail }
        )
      ]
    case 'project-blocked':
      return [
        ...result.blockers.map((blocker) => wslDriveProjectBlockerMessage(blocker, t)),
        nothingMoved(t)
      ]
    case 'move-pending':
      return [
        t('wslDriveWorktreeMove.result.movePending', 'An earlier move finishes when Orca restarts.')
      ]
    case 'not-moved':
      return result.worktrees.flatMap((row) => {
        if (row.outcome === 'changed' && !row.check.canMove) {
          return [`${row.path}: ${worktreeMoveBlockerMessage(row.check.blocker, t)}`, wentBack(t)]
        }
        if (row.outcome === 'changed') {
          return [changedSinceCheck(row.path, t), wentBack(t)]
        }
        if (row.outcome === 'left') {
          return [
            t(
              'wslDriveWorktreeMove.result.left',
              '{{path}} changed during the move, so Orca left both folders as they are. The project stays on WSL Git.',
              { path: row.path }
            )
          ]
        }
        return row.outcome === 'put-back' && row.detail
          ? [gitRefusal(row.path, row.detail, t), wentBack(t)]
          : []
      })
    case 'distro-stopped':
    case 'distro-unverifiable':
    case 'windows-git-missing':
    case 'windows-git-too-old':
    case 'records-unreadable':
    case 'not-applicable':
    case 'restarting':
    case 'restarting-unsettled':
      return null
  }
}

function gitRefusal(path: string, detail: string, t: Translate): string {
  switch (detail) {
    case 'distro_worktree_windows_git_too_old':
      return t(
        'wslDriveWorktreeMove.result.gitTooOld',
        'This Git for Windows is too old to move workspaces. Update it to 2.33 or later.'
      )
    case 'distro_worktree_branch_changed':
      return changedSinceCheck(path, t)
    case 'distro_worktree_target_incomplete':
      return t(
        'wslDriveWorktreeMove.result.incomplete',
        'Git recreated {{path}}, but its files differ from the commit.',
        { path }
      )
    default:
      return t(
        'wslDriveWorktreeMove.result.gitRefused',
        'Git couldn’t recreate {{path}}. Git’s message: {{detail}}',
        { path, detail }
      )
  }
}

const changedSinceCheck = (path: string, t: Translate): string =>
  t('wslDriveWorktreeMove.result.changedOne', '{{path}} changed since the check.', { path })
const nothingMoved = (t: Translate): string =>
  t('wslDriveWorktreeMove.result.nothingMoved', 'Nothing was moved.')
const wentBack = (t: Translate): string =>
  t('wslDriveWorktreeMove.result.wentBack', 'No workspace was moved; the project stays on WSL Git.')
