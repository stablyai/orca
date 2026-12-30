import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import { pickPaneRowFacets } from '#shared/program-status/user-attention'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  pickHostTurnEnd,
  pickParsedAgentStatusPayload
} from '../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeAgentRowSnapshot } from './runtime-hook-agent-row-selection'

export type HookLiveAgentRow = Pick<
  RuntimeAgentRowSnapshot,
  | 'payload'
  | 'observation'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'stateStartedAt'
  | 'personSentAt'
  | 'promptInteractionDigest'
  | 'turnEndedAt'
  | 'turnEndDisposition'
  | 'worktreeId'
  | 'programStatus'
  | 'userAttention'
  | 'paneSleep'
>

export function publishedSubmission(row: AgentStatusIpcPayload) {
  if (row.personSentAt !== undefined) {
    return { personSentAt: row.personSentAt }
  }
  return row.promptInteractionKey && !row.commandOnly && !row.restoredUnconfirmed
    ? { promptInteractionDigest: threadPromptDigest(row.promptInteractionKey) }
    : {}
}

export function toHookLiveAgentRow(row: AgentStatusIpcPayload): HookLiveAgentRow {
  return {
    payload: pickParsedAgentStatusPayload(row),
    ...(row.observation ? { observation: row.observation } : {}),
    updatedAt: row.receivedAt,
    ...(row.evidenceObservedAt !== undefined ? { evidenceObservedAt: row.evidenceObservedAt } : {}),
    stateStartedAt: row.stateStartedAt ?? row.receivedAt,
    ...publishedSubmission(row),
    ...pickHostTurnEnd(row),
    ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
    ...pickPaneRowFacets(row),
    ...(row.paneSleep ? { paneSleep: row.paneSleep } : {})
  }
}
