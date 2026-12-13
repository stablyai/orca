import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentTurnVerdict } from '../../../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { readAgentJournalTurnOutcome } from '../../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  NativeChatPreviewWorker,
  NativeChatWorkerPreview
} from '../../subagents/native-chat-open-subagent'
import {
  codexWorkerActivity,
  type useCodexWorkerDispatchJournal
} from './native-chat-codex-worker-journal'

/** The host records workers launched through Orchestration as agent-start facts, not provider subagents. */
export function codexDispatchChildren(
  turnItems: readonly AgentJournalRenderItem[],
  parent: NativeChatWorkerPreview
): ReadonlyMap<string, NativeChatWorkerPreview> {
  const children = new Map<string, NativeChatWorkerPreview>()
  for (const { body, itemId, observedAt, agentId, shortened } of turnItems) {
    if (body.kind !== 'agent-start' || agentId !== undefined || shortened) {
      continue
    }
    const { dispatchId, worker, task } = body
    const chatSessionId = worker.party.orcaSessionId
    if (
      worker.agent !== 'codex' ||
      !chatSessionId ||
      worker.host ||
      dispatchId === parent.worker.dispatchId
    ) {
      continue
    }
    children.set(itemId, {
      target: parent.target,
      prompt: task,
      parent,
      worker: {
        dispatchId,
        title: worker.name ?? worker.party.address,
        chatSessionId,
        host: parent.worker.host,
        hostEnvironmentId: parent.worker.hostEnvironmentId,
        state: 'unverifiable',
        startedAt: observedAt,
        settledAt: null
      }
    })
  }
  return children
}

export function codexDispatchChildActivity(
  worker: NativeChatPreviewWorker,
  { lifecycle, working, rows }: ReturnType<typeof useCodexWorkerDispatchJournal>
): NativeChatPreviewWorker {
  const verdict = agentTurnVerdict({
    state: lifecycle?.state ?? null,
    outcome: readAgentJournalTurnOutcome(lifecycle)
  })
  let state: NativeChatPreviewWorker['state'] = 'unverifiable'
  if (working) {
    state = 'working'
  } else if (verdict === 'success') {
    state = 'completed'
  } else if (verdict === 'failure') {
    state = 'failed'
  } else if (verdict === 'cancellation' || verdict === 'interruption' || verdict === 'superseded') {
    state = 'stopped'
  }
  return {
    ...worker,
    state,
    settledAt: lifecycle?.completedAt ?? null,
    progressNote: working ? codexWorkerActivity(rows, working) : undefined,
    summary: state === 'completed' ? rows.findLast((row) => row.text)?.text : undefined
  }
}
