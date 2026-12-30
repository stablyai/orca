import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WorkspaceCleanupBlocker } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { formatAtRiskLocalFileNames } from '@/lib/workspace/display/at-risk-local-files-label'

export function getWorkspaceCleanupBlockerLabel(blocker: WorkspaceCleanupBlocker): string {
  switch (blocker) {
    case 'main-worktree':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.mainWorkspaceBlocker',
        'Main workspace'
      )
    case 'locked-by-git':
      return translate('workspaceCleanup.removal.toast.reason.lockedByGit', 'Locked by Git')
    case 'folder-repo':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.folderProjectBlocker',
        'Folder project'
      )
    case 'pinned':
      return translate('auto.components.workspace.cleanup.candidateRow.pinnedBlocker', 'Pinned')
    case 'active-workspace':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.activeWorkspaceBlocker',
        'Active workspace'
      )
    case 'running-terminal':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.runningTerminalBlocker',
        'Running terminal process'
      )
    case 'terminal-liveness-unknown':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.terminalLivenessUnknownBlocker',
        'Terminal liveness unknown'
      )
    case 'dirty-editor-buffer':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.dirtyEditorBufferBlocker',
        'Unsaved editor buffer'
      )
    case 'recent-visible-context':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.recentVisibleContextBlocker',
        'Recently visited tabs'
      )
    case 'live-agent':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.liveAgentBlocker',
        'Active agent'
      )
    case 'bot-work-active':
      return translate(
        'components.workspace.cleanup.candidateRow.botWorkActiveBlocker',
        'Bot work active'
      )
    case 'bot-workspace-shared':
      return translate(
        'components.workspace.cleanup.candidateRow.botWorkspaceSharedBlocker',
        'Needed by a bot'
      )
    case 'bot-storage-unverified':
      return translate(
        'components.workspace.cleanup.candidateRow.botStorageUnverifiedBlocker',
        'Bot state unverified'
      )
    case 'open-pr':
      return translate(
        'components.workspace.cleanup.candidateRow.openPrBlocker',
        'Open pull request'
      )
    case 'ssh-disconnected':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.sshDisconnectedBlocker',
        'Remote unavailable'
      )
    case 'wsl-stopped':
      return translate(
        'components.workspace.cleanup.candidateRow.wslStoppedBlocker',
        'WSL distro unavailable'
      )
    case 'git-status-error':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.gitStatusErrorBlocker',
        'Git status unavailable'
      )
    case 'dirty-files':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.dirtyFilesBlocker',
        'Changed files'
      )
    case 'extra-root-files':
      return translate(
        'components.workspace.cleanup.candidateRow.extraRootFilesBlocker',
        'Extra files in workspace root'
      )
    case 'ignored-files':
      return translate(
        'components.workspace.cleanup.candidateRow.ignoredFilesBlocker',
        'Ignored local files'
      )
    case 'unpushed-commits':
      return getUnpushedCommitsLabel()
    case 'unknown-base':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.unknownBaseBlocker',
        'Could not verify unpushed commits'
      )
    case 'dismissed':
      return translate('auto.components.workspace.cleanup.candidateRow.dismissedBlocker', 'Ignored')
  }
}

export function formatWorkspaceCleanupIgnoredFilesLabel(
  files: WorktreeAtRiskLocalFiles | null | undefined,
  t: Translate = translate
): string {
  const names = files ? formatAtRiskLocalFileNames(files, t) : null
  if (names) {
    return t(
      'components.workspace.cleanup.candidateRow.ignoredFilesNamed',
      'Ignored files: {{value0}}',
      { value0: names }
    )
  }
  if (files && !files.complete) {
    return t(
      'components.workspace.cleanup.candidateRow.ignoredFilesUnchecked',
      'Ignored files not fully checked'
    )
  }
  return getWorkspaceCleanupBlockerLabel('ignored-files')
}

export function getUnpushedCommitsLabel(t: Translate = translate): string {
  return t('auto.components.workspace.cleanup.candidateRow.unpushedCommits', 'Unpushed commits')
}

export function formatUnpushedCommitCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.workspace.cleanup.candidateRow.unpushedCommitsCount',
    'Unpushed commits: {{value0}}',
    { value0: count }
  )
}

export function getUncommittedChangesLabel(t: Translate = translate): string {
  return t(
    'auto.components.workspace.cleanup.candidateRow.uncommittedChanges',
    'Uncommitted changes'
  )
}
