/**
 * What Orca's own moves (Stage 2) did while the user was away: what moved, or that one stopped for
 * good and needs them. The move reloads the window when it commits and runs while nobody watches,
 * so a passing toast would be missed: the notice stays until dismissed, across reloads and
 * restarts, because main keeps it on the record until the window reports it seen.
 */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

const NOTICE_ID = 'wsl-move-auto-notice:'
/** The notices this window shows, by toast id, so one main cleared is taken down too. */
const shown = new Set<string>()

function seen(distro: string): void {
  void window.api.wslMove.orchestratorUserAction({ distro, action: 'notice-seen' })
}

function noticeText(record: WslMoveOrchestratorRecord, notice: WslMoveOrchestratorNotice) {
  const { distro } = record
  if (notice.kind === 'moved') {
    return {
      title: translate(
        'wslMove.orchestrator.autoMovedNotice',
        'Orca moved your {{distro}} projects to its WSL host while you were away.',
        { distro }
      ),
      description: translate(
        'wslMove.orchestrator.autoMovedNoticeDetail',
        'They open from the host now. The sidebar lists them under Moved to WSL hosts.'
      )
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
export function showWslAutoMoveNotices(records: Iterable<WslMoveOrchestratorRecord>): void {
  const current = new Set<string>()
  for (const record of records) {
    const notice = wslMoveVisibleNotice(record)
    if (!notice) {
      continue
    }
    const { distro } = record
    const id = `${NOTICE_ID}${distro.toLowerCase()}`
    current.add(id)
    const { title, description } = noticeText(record, notice)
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
