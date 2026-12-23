/**
 * What Orca's own moves (Stage 2) did while the user was away: what moved, that one stopped for
 * good and needs them, or that the projects left can't move without them. The move reloads the
 * window when it commits and runs while nobody watches, so a passing toast would be missed: the
 * notice stays until dismissed, across reloads and restarts, because main keeps it on the record
 * until the window reports it seen.
 */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'
import { joinSentences } from '../../../../shared/text/sentence-joining'

const NOTICE_ID = 'wsl-move-auto-notice:'
/** The notices this window shows, by toast id, so one main cleared is taken down too. */
const shown = new Set<string>()
/** Repos a shown notice lists that this window had no name for (its lists may load after it). */
const unnamed = new Set<string>()

/** Whether a repo a shown notice could not name has a name now: only then is it redrawn. */
export function wslAutoMoveNoticesGainNames(nameOf: WslAutoMoveNoticeRepoName): boolean {
  for (const id of unnamed) {
    if (nameOf(id) !== undefined) {
      return true
    }
  }
  return false
}

function seen(distro: string): void {
  void window.api.wslMove.orchestratorUserAction({ distro, action: 'notice-seen' })
}

/** A repo's name in this window's lists; undefined until they load, or once it is gone. */
export type WslAutoMoveNoticeRepoName = (repoId: string) => string | undefined

const NAMES_SHOWN = 3

/**
 * The repos the move left on this computer because their folder is already a project on the host
 * (or became one with this move), and what the user can do: the move never takes them on its own.
 */
function skippedText(
  distro: string,
  notice: Extract<WslMoveOrchestratorNotice, { kind: 'moved' | 'left-behind' }>,
  nameOf: WslAutoMoveNoticeRepoName
): string | null {
  const skipped = notice.skipped ?? []
  const count = skipped.length + (notice.skippedMore ?? 0)
  if (count === 0) {
    return null
  }
  const known = skipped.flatMap(({ id }) => nameOf(id) ?? [])
  const shown = known.slice(0, NAMES_SHOWN)
  const others = count - shown.length
  const names =
    shown.length === 0
      ? null
      : others > 0
        ? translate(
            'wslMove.orchestrator.autoMovedNoticeSkippedNamesMore',
            '{{names}} and {{others}} more',
            {
              names: shown.join(', '),
              others
            }
          )
        : shown.join(', ')
  return names
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeSkippedNamed',
        '{{count}} projects stayed on this computer because their folder is already a project on the WSL host: {{names}}. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.',
        {
          count,
          names,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because its folder is already a project on the WSL host: {{names}}. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.'
        }
      )
    : translate(
        'wslMove.orchestrator.autoMovedNoticeSkipped',
        '{{count}} projects stayed on this computer because their folder is already a project on the WSL host. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because its folder is already a project on the WSL host. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.'
        }
      )
}

function noticeText(
  record: WslMoveOrchestratorRecord,
  notice: WslMoveOrchestratorNotice,
  nameOf: WslAutoMoveNoticeRepoName
) {
  const { distro } = record
  if (notice.kind === 'moved') {
    const moved = translate(
      'wslMove.orchestrator.autoMovedNoticeDetail',
      'They open from the host now. The sidebar lists them under Moved to WSL hosts.'
    )
    const skipped = skippedText(distro, notice, nameOf)
    return {
      title: translate(
        'wslMove.orchestrator.autoMovedNotice',
        'Orca moved your {{distro}} projects to its WSL host while you were away.',
        { distro }
      ),
      description: joinSentences([moved, skipped ?? ''])
    }
  }
  if (notice.kind === 'left-behind') {
    return {
      title: translate(
        'wslMove.orchestrator.autoLeftBehindNotice',
        'Some {{distro}} projects stay on this computer.',
        { distro }
      ),
      description: skippedText(distro, notice, nameOf) ?? ''
    }
  }
  const { state } = record
  const line =
    state.kind === 'parked' && state.reason === notice.reason
      ? wslMoveOrchestratorLine(record)
      : null
  return {
    title: translate(
      'wslMove.orchestrator.autoStoppedNotice',
      'Orca stopped moving your {{distro}} projects on its own.',
      { distro }
    ),
    description:
      line?.text ??
      translate(
        'wslMove.orchestrator.autoStoppedNoticeDetail',
        'Check the {{distro}} host in Settings, then choose Check again.',
        { distro }
      )
  }
}

/** Shows each record's notice once (by id), and takes down any main no longer holds. */
export function showWslAutoMoveNotices(
  records: Iterable<WslMoveOrchestratorRecord>,
  nameOf: WslAutoMoveNoticeRepoName = () => undefined
): void {
  const current = new Set<string>()
  unnamed.clear()
  for (const record of records) {
    const notice = wslMoveVisibleNotice(record)
    if (!notice) {
      continue
    }
    if (notice.kind !== 'needs-attention') {
      for (const { id } of notice.skipped ?? []) {
        if (nameOf(id) === undefined) {
          unnamed.add(id)
        }
      }
    }
    const { distro } = record
    const id = `${NOTICE_ID}${distro.toLowerCase()}`
    current.add(id)
    const { title, description } = noticeText(record, notice, nameOf)
    toast(title, {
      id,
      description,
      duration: Infinity,
      action: {
        label: translate('wslMove.orchestrator.autoMovedNoticeOk', 'OK'),
        onClick: () => seen(distro)
      },
      // Only the user's dismissal: one this window makes (main cleared it) has nothing to report.
      onDismiss: () => {
        if (shown.has(id)) {
          seen(distro)
        }
      }
    })
  }
  for (const id of shown) {
    if (!current.has(id)) {
      // Forgotten first, so its onDismiss knows the user did not dismiss it.
      shown.delete(id)
      toast.dismiss(id)
    }
  }
  for (const id of current) {
    shown.add(id)
  }
}
