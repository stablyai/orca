import { openOrchestrationCrewAgent } from '@/lib/agent-session/open/open-agent-message-sender'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { translate } from '@/i18n/i18n'
import {
  type WorkerDockElsewhereEntry,
  workerDockClearable
} from '../../../../../../../shared/orchestration/dock/worker-dock'
import { truncateOutlinePreview } from '../../../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockRowView } from './WorkerDockRow'

/** Opens a tray row's worker; a worker that can't be opened says why in a toast. A worker that has
 *  ended (finished, failed, or stopped unexpectedly) opens its chat when one is left; when its host has
 *  nothing to open (one that never started, a closed terminal) the notice says how it ended instead of
 *  "can't find", with its reason and Clear where they apply. */
export function openWorkerDockRow(
  row: WorkerDockRowView,
  target: RuntimeClientTarget,
  clear?: (row: WorkerDockRowView) => void
): void {
  const ended = workerDockRowEnding(row)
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
    ended ? { ended: () => showWorkerDockNothingToOpen(row, ended, target, clear) } : undefined
  )
}

/** Opens the chat an Other chats row counts work in; one whose place is unknown says so in a toast. */
export function openWorkerDockElsewhere(
  entry: WorkerDockElsewhereEntry,
  target: RuntimeClientTarget
): void {
  void openOrchestrationCrewAgent(
    {
      partyKey: `elsewhere:${entry.source}`,
      role: 'worker',
      label:
        entry.title?.trim() ||
        translate('components.native-chat.workerDock.untitledChat', 'Untitled chat'),
      agentKind: 'unknown',
      status: 'running',
      ...(entry.workspaceId
        ? {
            openTarget: {
              kind: 'chat' as const,
              worktreeId: entry.workspaceId,
              sessionId: entry.sessionId
            }
          }
        : {})
    },
    target
  )
}

type Ending = 'finished' | 'failed' | 'unexpected'

// The card's title wraps; a long, prompt-like name is cut so how the worker ended stays in view.
const ENDED_TITLE_NAME_MAX = 40

/** How the row's worker ended, or null while it may still run. 'saving' is a worker that succeeded
 *  and whose report is still being stored; an unsettled 'unexpected' row is a live worker whose
 *  session dropped, not one that ended. */
function workerDockRowEnding(row: WorkerDockRowView): Ending | null {
  if (row.state === 'failed') {
    return 'failed'
  }
  if (row.state === 'unexpected' && row.settlement) {
    return 'unexpected'
  }
  return row.retired || row.state === 'saving' ? 'finished' : null
}

function endedTitle(ending: Ending, name: string): string {
  switch (ending) {
    case 'failed':
      return translate('components.native-chat.workerDock.endedFailedTitle', '{{name}} failed', {
        name
      })
    case 'unexpected':
      return translate(
        'components.native-chat.workerDock.endedUnexpectedTitle',
        '{{name}} stopped unexpectedly',
        { name }
      )
    case 'finished':
      return translate(
        'components.native-chat.workerDock.endedFinishedTitle',
        '{{name}} finished',
        {
          name
        }
      )
  }
}

function showWorkerDockNothingToOpen(
  row: WorkerDockRowView,
  ending: Ending,
  target: RuntimeClientTarget,
  clear: ((row: WorkerDockRowView) => void) | undefined
): void {
  const clearable = clear && !row.retired && workerDockClearable(row)
  const cut = row.name.length > ENDED_TITLE_NAME_MAX
  const name = cut ? `${truncateOutlinePreview(row.name, ENDED_TITLE_NAME_MAX - 1)}…` : row.name
  const reason = ending !== 'finished' ? row.reason?.trim() : undefined
  // A cut name leads the details, so the full name is still there to read.
  const detail = [cut ? row.name : null, reason].filter(Boolean).join('\n')
  showChatOpenUnavailable({
    title: endedTitle(ending, name),
    // What its host answered, not a claim that nothing exists: a lookup can also miss a record.
    message: translate(
      'components.native-chat.workerDock.endedNothingToOpen',
      'Orca found nothing to open.'
    ),
    ...(detail ? { detail } : {}),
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
