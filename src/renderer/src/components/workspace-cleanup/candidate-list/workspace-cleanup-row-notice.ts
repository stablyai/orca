import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupGroup } from '#shared/workspace-cleanup/workspace-cleanup-groups'
import {
  formatUnpushedCommitCount,
  formatWorkspaceCleanupIgnoredFilesLabel,
  getUncommittedChangesLabel,
  getUnpushedCommitsLabel,
  getWorkspaceCleanupBlockerLabel
} from './workspace-cleanup-candidate-labels'
import { getWorkspaceCleanupCandidateHostLabel } from './workspace-cleanup-host-label'
import { canForgetWorkspaceCleanupCandidateLocally } from '../removal/workspace-cleanup-forget-eligibility'

export type WorkspaceCleanupRowNotice = {
  /** Warning for local files at risk; plain for why a row cannot be deleted. */
  tone: 'warning' | 'plain'
  text: string
}

function getCannotDeleteText(
  candidate: WorkspaceCleanupCandidate,
  t: Translate,
  canForgetLocally: boolean
): string {
  if (candidate.blockers.includes('folder-repo')) {
    return t(
      'components.workspace.cleanup.row.notGit',
      'Not a git workspace. Remove the project from Orca instead.'
    )
  }
  if (candidate.blockers.includes('wsl-stopped')) {
    const distro = candidate.git.stoppedWslDistro
    if (distro) {
      return t(
        'components.workspace.cleanup.row.wslNotRunning',
        "{{distro}} isn't running, so its Git state wasn't checked.",
        { distro }
      )
    }
    return t(
      'components.workspace.cleanup.row.wslStopped',
      "Can't check its Git state while its WSL distro is unavailable."
    )
  }
  if (candidate.blockers.includes('ssh-disconnected')) {
    if (!canForgetLocally) {
      return t(
        'components.workspace.cleanup.row.unreachableReconnectOnly',
        "Can't reach {{host}}. Reconnect to delete.",
        { host: getWorkspaceCleanupCandidateHostLabel(candidate, t) }
      )
    }
    return t(
      'components.workspace.cleanup.row.unreachable',
      "Can't reach {{host}}. Reconnect to delete, or remove it from Orca.",
      { host: getWorkspaceCleanupCandidateHostLabel(candidate, t) }
    )
  }
  if (candidate.blockers.includes('locked-by-git')) {
    return t(
      'worktree.delete.lockedNoReason',
      'Locked by Git. Run git worktree unlock <worktree-path>, then retry.'
    )
  }
  return t(
    'components.workspace.cleanup.row.mainCheckout',
    "Can't delete the project's main checkout."
  )
}

function getLocalFileParts(candidate: WorkspaceCleanupCandidate, t: Translate): string[] {
  const parts: string[] = []
  const blockers = candidate.blockers
  const { git } = candidate
  const gitUnreadable =
    blockers.includes('git-status-error') ||
    blockers.includes('unknown-base') ||
    git.checkedAt === null
  if (blockers.includes('dirty-files') || git.clean === false) {
    parts.push(
      git.dirtyFileCount
        ? t('components.workspace.cleanup.row.uncommittedFiles', '{{count}} uncommitted files', {
            count: git.dirtyFileCount,
            defaultValue_one: '{{count}} uncommitted file'
          })
        : getUncommittedChangesLabel(t)
    )
  }
  if (blockers.includes('dirty-editor-buffer')) {
    parts.push(getWorkspaceCleanupBlockerLabel('dirty-editor-buffer'))
  }
  if (blockers.includes('extra-root-files')) {
    parts.push(getWorkspaceCleanupBlockerLabel('extra-root-files'))
  }
  if (blockers.includes('ignored-files')) {
    parts.push(formatWorkspaceCleanupIgnoredFilesLabel(git.atRiskLocalFiles, t))
  }
  if (blockers.includes('unpushed-commits')) {
    parts.push(
      git.upstreamAhead && git.upstreamAhead > 0
        ? formatUnpushedCommitCount(git.upstreamAhead, t)
        : getUnpushedCommitsLabel(t)
    )
  }
  if (gitUnreadable) {
    parts.push(t('components.workspace.cleanup.row.couldntCheck', "Couldn't check for changes"))
  }
  return parts
}

const BOT_HOLD_NOTICE_BLOCKERS = [
  'bot-work-active',
  'bot-workspace-shared',
  'bot-storage-unverified'
] as const

function getBotHoldParts(candidate: WorkspaceCleanupCandidate): string[] {
  return BOT_HOLD_NOTICE_BLOCKERS.filter((blocker) => candidate.blockers.includes(blocker)).map(
    (blocker) => getWorkspaceCleanupBlockerLabel(blocker)
  )
}

/** The row's one optional second line; null when nothing needs saying. */
export function getWorkspaceCleanupRowNotice(
  candidate: WorkspaceCleanupCandidate,
  group: WorkspaceCleanupGroup,
  t: Translate = translate,
  canForgetLocally = canForgetWorkspaceCleanupCandidateLocally(candidate)
): WorkspaceCleanupRowNotice | null {
  if (group === 'cannot-delete') {
    return { tone: 'plain', text: getCannotDeleteText(candidate, t, canForgetLocally) }
  }
  const parts = [...getLocalFileParts(candidate, t), ...getBotHoldParts(candidate)]
  return parts.length > 0 ? { tone: 'warning', text: parts.join(' · ') } : null
}
