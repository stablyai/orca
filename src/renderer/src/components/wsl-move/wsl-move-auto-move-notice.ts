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
  WslMoveNoticeSkipped,
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

const NOTICE_ID = 'wsl-move-auto-notice:'
/** The notices this window shows, by toast id, so one main cleared is taken down too. */
const shown = new Set<string>()
/** Projects a shown notice lists that this window had no name for (its lists may load after it). */
const unnamed = new Map<string, WslMoveNoticeSkipped['kind']>()

/** Whether a project a shown notice could not name has a name now: only then is it redrawn. */
export function wslAutoMoveNoticesGainNames(nameOf: WslAutoMoveNoticeProjectName): boolean {
  for (const [id, kind] of unnamed) {
    if (nameOf(id, kind) !== undefined) {
      return true
    }
  }
  return false
}

function seen(distro: string): void {
  void window.api.wslMove.orchestratorUserAction({ distro, action: 'notice-seen' })
}

/** A project's name in this window's lists; undefined until they load, or once it is gone. */
export type WslAutoMoveNoticeProjectName = (
  id: string,
  kind?: WslMoveNoticeSkipped['kind']
) => string | undefined

const NAMES_SHOWN = 3

function isPathConflict({ reason }: WslMoveNoticeSkipped): boolean {
  return reason === 'host-path-conflict' || reason === 'move-path-duplicate'
}

/** What the move left on this computer, and what the user can do about each kind of reason. */
function skippedText(
  distro: string,
  notice: Extract<WslMoveOrchestratorNotice, { kind: 'moved' | 'left-behind' }>,
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  const skipped = notice.skipped ?? []
  const conflicts = skipped.filter(isPathConflict)
  const blocked = skipped.filter((project) => !isPathConflict(project))
  const parts = [
    pathConflictText(distro, conflicts, nameOf),
    savedStateText(distro, blocked, nameOf),
    unlistedText(distro, notice.skippedMore ?? 0)
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' ') : null
}

/** The listed projects' names, or null before this window can name any. */
function namesText(
  skipped: readonly WslMoveNoticeSkipped[],
  count: number,
  limit: number,
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  const shown = skipped.flatMap(({ id, kind }) => nameOf(id, kind) ?? []).slice(0, limit)
  const others = count - shown.length
  if (shown.length === 0) {
    return null
  }
  return others > 0
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeSkippedNamesMore',
        '{{names}} and {{others}} more',
        { names: shown.join(', '), others }
      )
    : shown.join(', ')
}

/** Projects past the stored list: only their number was kept, not why each stayed. */
function unlistedText(distro: string, count: number): string | null {
  return count > 0
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeUnlisted',
        '{{count}} more projects also stayed on this computer. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} more project also stayed on this computer. Move projects on the {{distro}} host in Settings says why.'
        }
      )
    : null
}

function savedStateText(
  distro: string,
  skipped: readonly WslMoveNoticeSkipped[],
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  if (skipped.length === 0) {
    return null
  }
  const count = skipped.length
  const names = namesText(skipped, count, skipped.length, nameOf)
  return names
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeBlockedNamed',
        '{{count}} projects stayed on this computer because Orca can’t move some of their saved data yet: {{names}}. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          names,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because Orca can’t move some of its saved data yet: {{names}}. Move projects on the {{distro}} host in Settings says why.'
        }
      )
    : translate(
        'wslMove.orchestrator.autoMovedNoticeBlocked',
        '{{count}} projects stayed on this computer because Orca can’t move some of their saved data yet. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because Orca can’t move some of its saved data yet. Move projects on the {{distro}} host in Settings says why.'
        }
      )
}

/**
 * The projects whose folder is already a project on the host (or became one with this move): the
 * move never takes them on its own.
 */
function pathConflictText(
  distro: string,
  skipped: readonly WslMoveNoticeSkipped[],
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  if (skipped.length === 0) {
    return null
  }
  const count = skipped.length
  const names = namesText(skipped, count, NAMES_SHOWN, nameOf)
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
  nameOf: WslAutoMoveNoticeProjectName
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
      description: skipped ? `${moved} ${skipped}` : moved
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
  nameOf: WslAutoMoveNoticeProjectName = () => undefined
): void {
  const current = new Set<string>()
  unnamed.clear()
  for (const record of records) {
    const notice = wslMoveVisibleNotice(record)
    if (!notice) {
      continue
    }
    if (notice.kind !== 'needs-attention') {
      for (const { id, kind } of notice.skipped ?? []) {
        if (nameOf(id, kind) === undefined) {
          unnamed.set(id, kind)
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
