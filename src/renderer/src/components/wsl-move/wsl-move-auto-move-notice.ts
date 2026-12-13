/**
 * Orca's own move (Stage 2) runs while the user is away and reloads the window when it commits, so
 * a passing toast would be missed. Its notice stays until the user dismisses it, across reloads and
 * restarts: main keeps the record's `autoMoveNotice` until the window reports it seen.
 */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const NOTICE_ID = 'wsl-move-auto-moved:'

export function isWslAutoMoveUnseen(record: WslMoveOrchestratorRecord): boolean {
  return record.autoMoveNotice !== undefined && !record.autoMoveNotice.pending
}

function seen(distro: string): void {
  void window.api.wslMove.orchestratorUserAction({ distro, action: 'notice-seen' })
}

/** Shows (once per distro, deduplicated by id) the notice of every move Orca made on its own. */
export function showWslAutoMoveNotices(records: Iterable<WslMoveOrchestratorRecord>): void {
  for (const record of records) {
    if (!isWslAutoMoveUnseen(record)) {
      continue
    }
    const { distro } = record
    toast(
      translate(
        'wslMove.orchestrator.autoMovedNotice',
        'Orca moved your {{distro}} projects to its WSL host while you were away.',
        { distro }
      ),
      {
        id: `${NOTICE_ID}${distro.toLowerCase()}`,
        description: translate(
          'wslMove.orchestrator.autoMovedNoticeDetail',
          'They open from the host now. The sidebar lists them under Moved to WSL hosts.'
        ),
        duration: Infinity,
        action: {
          label: translate('wslMove.orchestrator.autoMovedNoticeOk', 'OK'),
          onClick: () => seen(distro)
        },
        onDismiss: () => seen(distro)
      }
    )
  }
}
