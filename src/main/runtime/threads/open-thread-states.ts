import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import { chatPromptIds } from '#shared/notifications/thread-snooze'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  choiceHolds,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadChoice,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ThreadState } from '#shared/threads/thread-wire'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  ThreadRow,
  ThreadSnoozeState
} from '../push/notifications/thread-notification-snoozes'
import type { RuntimeWorktreeAgentSource } from '../workspaces/process-listing/runtime-worktree-agent-source'
import type { ThreadRecordStore } from './thread-record-store'

type Orchestration = Readonly<Record<string, { parentPaneKey?: string | null }>> | null | undefined

export function openThreadIdentity(
  pane: string,
  workspace: string | undefined,
  agent: string | null | undefined,
  provider: string | undefined
): ThreadIdentity | undefined {
  const chat = chatPaneKeySessionId(pane) ?? undefined
  return workspace && agent
    ? { workspace, agent, pane, ...(chat ? { chat } : provider ? { provider } : {}) }
    : undefined
}

type RunningRow = Pick<
  RuntimeWorktreeAgentSource,
  'paneKey' | 'state' | 'updatedAt' | 'restoredUnconfirmed' | 'mainAgent' | 'structuredHost'
>

/** The agents that work or wait on the person, with every agent that started one of them. */
export function runningPanes(
  rows: Iterable<RunningRow>,
  orchestration: Orchestration,
  now: number
): ReadonlySet<string> {
  const running = new Set<string>()
  for (const source of rows) {
    const live = { ...source, structuredHostOwned: source.structuredHost === 'owned' || undefined }
    if (!isFreshNonDoneAgentStatus(live, now)) {
      continue
    }
    for (
      let pane: string | null | undefined = source.paneKey;
      pane && !running.has(pane);
      pane = orchestration?.[pane]?.parentPaneKey
    ) {
      running.add(pane)
    }
  }
  return running
}

/** A chat's row lacks what its summary says of the person's messages and the prompts that wait on them. */
export function withChatFacts(row: AgentStatusIpcPayload): ThreadRow {
  const chat = chatPaneKeySessionId(row.paneKey)
  const summary = chat && getStructuredAgentSessionHost()?.readStatusSummary(chat)
  if (!summary) {
    return row
  }
  const { personSentAt = row.personSentAt } = summary
  return { ...row, personSentAt, pendingPromptIds: chatPromptIds(summary) }
}

/** What a snooze or an earlier return adds to a thread. `lastAt`: its newest activity by the agent or person. */
export function returnFields(
  snooze: ThreadSnoozeState,
  choice: ThreadChoice | undefined,
  lastAt: number,
  now: number
): Partial<Pick<ThreadState, 'snoozedForMs' | 'snoozedUntil' | 'returnedAt'>> & {
  state?: 'snoozed' | 'woke'
} {
  if (snooze && 'until' in snooze) {
    return { state: 'snoozed', snoozedForMs: snooze.until - now, snoozedUntil: snooze.until }
  }
  const returnedAt = Math.max(snooze?.returnedAt ?? 0, choice?.returnedAt ?? 0)
  return {
    ...(snooze && !snooze.seen ? { state: 'woke' } : {}),
    ...(returnedAt > lastAt ? { returnedAt } : {})
  }
}

export function openThreadState(
  store: ThreadRecordStore,
  source: RuntimeWorktreeAgentSource,
  {
    running,
    newsYetToStand,
    closedLook,
    now
  }: {
    running: boolean
    newsYetToStand: boolean
    closedLook: (record: ThreadRecord | undefined) => ThreadRecord['last']
    now: number
  }
): ThreadState | undefined {
  const { paneKey, worktreeId, agentType, providerSessionId, status } = source
  const thread = openThreadIdentity(paneKey, worktreeId, agentType, providerSessionId)
  if (!thread) {
    return undefined
  }
  const id = threadKey(thread)
  const record = findThreadRecord(store.records(), thread)
  const choice = record?.choice
  const facts = withChatFacts(status)
  const snooze = store.savedSnooze(thread)
    ? store.snoozeState(thread, newsYetToStand ? undefined : facts, now)
    : undefined
  const turn = threadTurn(status)
  const { at, title } = closedLook(record) ?? {}
  // An agent resumed in the middle of a turn has no words of its own yet either.
  const last = record?.last
  const isSilent = !status.prompt && !(last && (facts.personSentAt ?? 0) > last.at)
  const name = title ?? (isSilent ? last?.title : undefined)
  const past = { ...(at === undefined ? {} : { at }), ...(name ? { title: name } : {}) }
  // Done ends a snooze and its Woke mark, so either still there came later.
  if (
    !(snooze && ('until' in snooze || !snooze.seen)) &&
    !running &&
    choice?.state === 'done' &&
    choiceHolds(choice, turn)
  ) {
    return { id, state: 'done', doneAt: choice.doneAt ?? choice.at, ...past }
  }
  const lastAt = Math.max(at ?? turn ?? status.stateStartedAt, facts.personSentAt ?? 0)
  return {
    id,
    state: 'open',
    ...past,
    ...returnFields(snooze, choice, lastAt, now),
    ...(running ? { running: true } : {})
  }
}

/** A chat not opened since this server started has no message time in its status, only in its record. */
function savedPersonSentAt(paneKey: string): number | undefined {
  const chat = chatPaneKeySessionId(paneKey)
  return chat
    ? getStructuredAgentSessionHost()?.deps.store.getConversation(chat)?.lastTurn?.personSentAt
    : undefined
}

/** Desktop's place for a row in its thread list: the person's last message, else its turn while that is known. */
export function placedAt(
  store: ThreadRecordStore,
  { paneKey, worktreeId, agentType, providerSessionId, status }: RuntimeWorktreeAgentSource,
  closedLook: (record: ThreadRecord | undefined) => ThreadRecord['last']
): number {
  const { personSentAt = savedPersonSentAt(paneKey) } = withChatFacts(status)
  const at = personSentAt || threadTurn(status)
  if (at) {
    return at
  }
  // Reopening a thread is not a message, so it keeps the place it had.
  const thread = openThreadIdentity(paneKey, worktreeId, agentType, providerSessionId)
  const last = thread && closedLook(findThreadRecord(store.records(), thread))
  return last?.turn ?? last?.at ?? status.stateStartedAt
}
