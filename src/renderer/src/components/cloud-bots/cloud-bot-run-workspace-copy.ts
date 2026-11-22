// Words for where a task's work lives (DESIGN 4.4.2, 13.19): the original disk, a rebuild from the
// work branch, and the old disk a takeover leaves read-only after a handback.
import type { Translate } from '@/i18n/use-translate'
import type { RunDetail, WorkspaceView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { shortSha } from './cloud-bot-run-actions'

type HandbackSaved = NonNullable<WorkspaceView['handbackSaved']>[number]

export function formatCloudBotDate(at: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
}

/** The workspace's state, or null when there's nothing worth saying. */
export function cloudBotWorkspaceLine(
  workspace: WorkspaceView,
  t: Translate,
  locale: string
): string | null {
  const start = workspace.lastStart
  if (start?.allocation === 'rebuilt' && start.startSha) {
    return t(
      'cloudBots.workspace.rebuilt',
      'Rebuilt from commit {{sha}}. Uncommitted files and running processes from the original are gone.',
      { sha: shortSha(start.startSha) }
    )
  }
  if (workspace.allocation === 'reconstruct' && workspace.workHeadSha) {
    return t(
      'cloudBots.workspace.reconstruct',
      'Will be rebuilt from commit {{sha}} on the next follow-up.',
      { sha: shortSha(workspace.workHeadSha) }
    )
  }
  if (workspace.allocation === 'original' && workspace.diskUntil) {
    return t('cloudBots.workspace.original', 'Original workspace, kept until {{date}}.', {
      date: formatCloudBotDate(workspace.diskUntil, locale)
    })
  }
  return null
}

/** The caller's own kept old disks, not yet dismissed. */
export function myHandbackSaved(run: RunDetail, meUserId: string | null): HandbackSaved[] {
  if (!meUserId) {
    return []
  }
  return run.workspaces.flatMap((workspace) =>
    (workspace.handbackSaved ?? []).filter(
      (entry) => entry.userId === meUserId && !entry.dismissedAt && entry.sandboxId
    )
  )
}

export function cloudBotHandbackSavedLine(entry: HandbackSaved, t: Translate): string {
  const files = entry.dirtyFiles
  const commits = entry.unpushedCommits
  if (files != null && commits != null) {
    return t(
      'cloudBots.handback.savedCounts',
      'Your unpushed changes ({{files}}, {{commits}}) were saved on the old workspace. Open it from Needs you to copy them.',
      {
        files: t('cloudBots.handback.files', '{{count}} files', {
          count: files,
          defaultValue_one: '{{count}} file'
        }),
        commits: t('cloudBots.handback.commits', '{{count}} commits', {
          count: commits,
          defaultValue_one: '{{count}} commit'
        })
      }
    )
  }
  return t(
    'cloudBots.handback.saved',
    'Your unpushed changes were saved on the old workspace. Open it from Needs you to copy them.'
  )
}

/** waiting_review and its end (DESIGN 13.17, 13.19). */
export function cloudBotReviewLine(run: RunDetail, t: Translate, locale: string): string | null {
  if (run.outcome === 'review_window_ended') {
    return t('cloudBots.review.ended', 'Orca stopped watching this PR; it’s still open.')
  }
  if (run.phase !== 'waiting_review') {
    return null
  }
  return run.reviewWindowEndsAt
    ? t(
        'cloudBots.review.waitingUntil',
        'Follow-ups update this PR. Orca watches it until {{date}}.',
        { date: formatCloudBotDate(run.reviewWindowEndsAt, locale) }
      )
    : t('cloudBots.review.waiting', 'Follow-ups update this PR.')
}
