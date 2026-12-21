import type { MessageRow } from '../db/orchestration-records'
export type CoordinatorMessageAction = 'reconcile' | 'owner_attention' | 'observe' | 'ignore'
export function coordinatorMessageAction(
  message: Pick<MessageRow, 'type'>
): CoordinatorMessageAction {
  switch (message.type) {
    case 'worker_done':
    case 'merge_ready':
      return 'reconcile'
    case 'question':
    case 'handoff':
    case 'escalation':
    case 'decision_gate':
      return 'owner_attention'
    case 'status':
    case 'heartbeat':
    case 'dispatch':
      return 'observe'
    default:
      return 'ignore'
  }
}
