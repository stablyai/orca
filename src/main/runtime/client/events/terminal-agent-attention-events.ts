import { randomUUID } from 'node:crypto'
import type {
  AgentPaneChange,
  AgentTransitionDetector
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

/** The notice for a pane that just finished or started needing input; null for every other change. */
export function terminalAgentAttentionEvent(change: AgentPaneChange): AttentionEvent | null {
  if (change.kind === 'observed' && change.renewedAttention && change.workspace) {
    return {
      type: 'terminalAgentAttention',
      worktreeId: change.workspace.worktreeId,
      renewedAttention: true
    }
  }
  if (change.kind !== 'moved' || change.from === change.to) {
    return null
  }
  if (change.to !== 'done' && change.to !== 'needs-you') {
    return null
  }
  return { type: 'terminalAgentAttention', worktreeId: change.workspace.worktreeId }
}

type AttentionEvent = Extract<RuntimeClientEvent, { type: 'terminalAgentAttention' }>

export function createAttentionNoticeStream(options: { renewed: boolean; shared: boolean }) {
  let previousNoticeId: string | undefined
  return ({ type, worktreeId, renewedAttention }: AttentionEvent): AttentionEvent | null => {
    if (!options.renewed) {
      return renewedAttention ? null : { type, worktreeId }
    }
    // The teammate tracker filters after this point, so its stream cannot promise continuity.
    if (options.shared) {
      return { type, worktreeId }
    }
    const noticeId = randomUUID()
    const notice = { type, worktreeId, noticeId, previousNoticeId }
    previousNoticeId = noticeId
    return notice
  }
}

/** A paired desktop with a hidden window hears its agents' news only through mirrors it parked. */
export function publishTerminalAgentAttention(
  transitions: Pick<AgentTransitionDetector, 'subscribeHostLists'>,
  emit: (event: AttentionEvent) => void
): () => void {
  return transitions.subscribeHostLists((change) => {
    const event = terminalAgentAttentionEvent(change)
    if (event) {
      emit(event)
    }
  })
}
