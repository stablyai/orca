/** What an offline project's menu says about its distro's move; null while nothing holds it up. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { isWslMoveFailingRepeatedly, wslMoveFailureReason } from './wsl-move-failing-tries'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

export function wslMoveOfflineStatus(
  record: WslMoveOrchestratorRecord | undefined,
  t: Translate = translate
): string | null {
  if (record?.state.kind === 'parked' || record?.state.kind === 'deferred') {
    return wslMoveOrchestratorLine(record, t)?.text ?? null
  }
  if (record?.state.kind !== 'backoff' || !isWslMoveFailingRepeatedly(record)) {
    return null
  }
  const failed = t(
    'wslMove.offline.triesFailed',
    "The last tries to move projects to the {{distro}} host didn't work.",
    { distro: record.distro }
  )
  const reason = wslMoveFailureReason(record.state, record.distro, t)
  return reason ? `${failed} ${reason}` : failed
}
