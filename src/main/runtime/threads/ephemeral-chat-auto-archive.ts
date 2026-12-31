import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import { isAgentStatusHeldOpenByChildWork } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  choiceHolds,
  findThreadRecord,
  threadTurn,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { ThreadRecordStore } from './thread-record-store'
import type { ThreadsDeps } from './threads-contract'

const MAX_TITLE_CHARS = 200

type EphemeralRow = Pick<
  AgentStatusIpcPayload,
  | 'paneKey'
  | 'worktreeId'
  | 'prompt'
  | 'state'
  | 'stateStartedAt'
  | 'turnStartedAt'
  | 'commandOnly'
  | 'mainAgent'
>

function isEphemeralChatSettled(
  chat: AgentSessionConversationView,
  pane: string,
  agents: Pick<ThreadsDeps['agents'], 'readAgentStatusOfPanes'>,
  row: EphemeralRow | undefined,
  now: number
): boolean {
  if (row) {
    return row.state === 'done' && !isAgentStatusHeldOpenByChildWork(row)
  }
  const [live] = agents.readAgentStatusOfPanes([pane])
  if (live) {
    const active = isFreshNonDoneAgentStatus(
      {
        ...live,
        updatedAt: live.evidenceObservedAt ?? live.receivedAt,
        structuredHostOwned: live.structuredHost === 'owned' || undefined
      },
      now
    )
    if (active || live.state !== 'done' || isAgentStatusHeldOpenByChildWork(live)) {
      return false
    }
  }
  return chat.lastTurn?.state === 'settled'
}

function buildFallbackLook(
  chat: AgentSessionConversationView,
  prior: ThreadRecord | undefined,
  row: EphemeralRow | undefined,
  turn: number | undefined
): NonNullable<ThreadRecord['last']> {
  if (prior?.last) {
    return prior.last
  }
  const fallbackTitle =
    chat.conversationName ||
    (row ? getAgentRowPrimaryText({ prompt: row.prompt }) : '') ||
    chat.lastTurn?.prompt ||
    formatAgentTypeLabel(chat.provider)
  return {
    title: fallbackTitle.slice(0, MAX_TITLE_CHARS),
    at: row?.stateStartedAt ?? chat.lastTurn?.at ?? chat.updatedAt,
    ...(turn === undefined ? {} : { turn })
  }
}

/** Auto-archives an `--ephemeral` chat once it is settled with no open tab, unless the user explicitly restored it for this turn. */
export function maybeAutoArchiveEphemeralChat(input: {
  sessionId: string
  store: ThreadRecordStore
  deps: Pick<ThreadsDeps, 'agents' | 'bots'>
  row?: EphemeralRow
  now?: number
}): boolean {
  const chatStore = getStructuredAgentSessionHost()?.deps.store
  const chat = chatStore?.getConversation(input.sessionId)
  if (
    !chatStore ||
    !chat ||
    chat.ephemeral !== true ||
    chatStore.deletedChats.hasSession(input.sessionId) ||
    chatStore.isSessionTabVisible(input.sessionId)
  ) {
    return false
  }
  const workspace = chat.location.workspaceId
  const pane = chatPaneKey(input.sessionId)
  if (
    !isOwnerFiled(workspace) ||
    input.deps.bots.botOfWorkspace(workspace) ||
    input.deps.bots.agentOrchestrationByPaneKey()?.[pane] !== undefined
  ) {
    return false
  }
  const now = input.now ?? Date.now()
  if (!isEphemeralChatSettled(chat, pane, input.deps.agents, input.row, now)) {
    return false
  }
  const identity = { workspace, agent: chat.provider, chat: input.sessionId, pane }
  const prior = findThreadRecord(input.store.records(), identity)
  if (prior?.choice?.state === 'deleted') {
    return false
  }
  const priorChoiceAt = prior?.choice?.at ?? 0
  const turn = threadTurn(input.row) ?? prior?.last?.turn
  // Respect an existing done choice or an explicit user unarchive for the current turn.
  if (choiceHolds(prior?.choice, turn)) {
    return false
  }
  const at = Math.max(now, priorChoiceAt + 1)
  input.store.put({
    ...identity,
    choice: {
      state: 'done',
      at,
      ...(turn === undefined ? {} : { turn }),
      doneAt: at
    },
    last: buildFallbackLook(chat, prior, input.row, turn)
  })
  return true
}
