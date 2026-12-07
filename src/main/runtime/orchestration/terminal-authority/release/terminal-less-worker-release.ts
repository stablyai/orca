import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow,
  WorkerDispatchRow
} from '../../db/orchestration-records'

const SETTLED_DISPATCH_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'circuit_broken'
])

function startOptionsReusedTerminal(startOptionsJson: string): boolean {
  try {
    const parsed: unknown = JSON.parse(startOptionsJson)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'terminal' in parsed &&
      Boolean(parsed.terminal)
    )
  } catch {
    return false
  }
}

function remoteAttachmentOnlyReusedAgentTerminal(effectsJson: string): boolean {
  try {
    const effects: unknown = JSON.parse(effectsJson)
    if (!Array.isArray(effects)) {
      return false
    }
    let reusedAgent = false
    for (const effect of effects) {
      if (
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        'role' in effect &&
        effect.kind === 'terminal' &&
        effect.role === 'agent'
      ) {
        if ('action' in effect && effect.action === 'reused') {
          reusedAgent = true
        } else {
          return false
        }
      }
    }
    return reusedAgent
  } catch {
    return false
  }
}

/** Whether a settled local worker without a custody row owns no terminal and can mark itself released. */
export function canReleaseWorkerWithoutOwnedTerminal(
  dispatch: DispatchContextRow,
  worker: WorkerDispatchRow
): boolean {
  if (!SETTLED_DISPATCH_STATUSES.has(dispatch.status)) {
    return false
  }
  // A worker that bound dispatch authority without a custody row (e.g. legacy terminal) may still run.
  if (
    dispatch.assignee_handle !== null ||
    dispatch.assignee_pane_key !== null ||
    dispatch.assignee_orca_session_id !== null ||
    dispatch.process_incarnation !== null
  ) {
    return false
  }
  if (worker.agent_terminal_handle === null) {
    return true
  }
  // Failed pre-handover chat sessions were torn down on failure; unbound reused terminals were never owned.
  return (
    worker.state === 'failed' &&
    (isStructuredWorkerHandle(worker.agent_terminal_handle) ||
      startOptionsReusedTerminal(worker.start_options))
  )
}

/** Whether a settled remote attachment without a custody row owns no terminal and can mark itself released. */
export function canReleaseRemoteAttachmentWithoutOwnedTerminal(
  attachment: RemoteDispatchAttachmentRow
): boolean {
  if (attachment.pane_key !== null || attachment.process_incarnation !== null) {
    return false
  }
  if (attachment.terminal_handle === null) {
    return true
  }
  return (
    attachment.state === 'failed' &&
    (isStructuredWorkerHandle(attachment.terminal_handle) ||
      remoteAttachmentOnlyReusedAgentTerminal(attachment.effects))
  )
}
