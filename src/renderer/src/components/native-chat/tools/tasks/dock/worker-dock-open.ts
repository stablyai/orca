import { openOrchestrationCrewAgent } from '@/lib/agent-session/open/open-agent-message-sender'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { translate } from '@/i18n/i18n'
import { workerDockClearable } from '../../../../../../../shared/orchestration/dock/worker-dock'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockRowView } from './WorkerDockRow'

/** Opens a tray row's worker; a worker that can't be opened says why in a toast. When a worker that
 *  has ended (failed, or stopped unexpectedly and settled) has nothing to open — one that never
 *  started, say — the notice says how it ended, with its reason and Clear, since the row's mark is
 *  all the tray shows of it. */
export function openWorkerDockRow(
  row: WorkerDockRowView,
  target: RuntimeClientTarget,
  clear?: (row: WorkerDockRowView) => void
): void {
  void openOrchestrationCrewAgent(
    {
      partyKey: row.id,
      role: 'worker',
      label: row.name,
      agentKind: 'unknown',
      status: row.state,
      openTarget: { kind: 'dispatch', address: `dispatch:${row.dispatchId}` }
    },
    target,
    workerDockRowEnded(row)
      ? { ended: () => showWorkerDockNothingToOpen(row, target, clear) }
      : undefined
  )
}

/** An unsettled 'unexpected' row is a live worker whose session dropped, not one that ended. */
function workerDockRowEnded(row: WorkerDockRowView): boolean {
  return row.state === 'failed' || (row.state === 'unexpected' && Boolean(row.settlement))
}

function showWorkerDockNothingToOpen(
  row: WorkerDockRowView,
  target: RuntimeClientTarget,
  clear: ((row: WorkerDockRowView) => void) | undefined
): void {
  const name = row.name
  const clearable = clear && !row.retired && workerDockClearable(row)
  showChatOpenUnavailable({
    title:
      row.state === 'failed'
        ? translate('components.native-chat.workerDock.endedFailedTitle', '{{name}} failed', {
            name
          })
        : translate(
            'components.native-chat.workerDock.endedUnexpectedTitle',
            '{{name}} stopped unexpectedly',
            { name }
          ),
    // What its host answered, not a claim that nothing exists: a lookup can also miss a record.
    message: translate(
      'components.native-chat.workerDock.endedNothingToOpen',
      'Orca found no chat or terminal for it to open.'
    ),
    ...(row.reason?.trim() ? { detail: row.reason } : {}),
    retry: () => openWorkerDockRow(row, target, clear),
    ...(clearable
      ? {
          action: {
            label: translate('components.native-chat.workerDock.clear', 'Clear'),
            run: () => clear(row)
          }
        }
      : {})
  })
}
