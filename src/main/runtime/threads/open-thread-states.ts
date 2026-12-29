import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  choiceHolds,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadIdentity
} from '#shared/threads/thread-record'
import type { ThreadState } from '#shared/threads/thread-wire'
import { threadSnoozeState } from '../push/notifications/thread-notification-snoozes'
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

export type SnoozeOrWake = Pick<ThreadState, 'snoozedForMs' | 'snoozedUntil'> & {
  state: 'snoozed' | 'woke'
}

export function snoozeOrWake(
  store: ThreadRecordStore,
  pane: string,
  row: AgentStatusIpcPayload | undefined,
  now: number
): SnoozeOrWake | undefined {
  const snooze = threadSnoozeState(store.snooze(pane), row, now)
  if (!snooze) {
    return undefined
  }
  if ('until' in snooze) {
    return { state: 'snoozed', snoozedForMs: snooze.until - now, snoozedUntil: snooze.until }
  }
  return store.hasSeenWake(pane, snooze.wokeAt) ? undefined : { state: 'woke' }
}

export function openThreadState(
  store: ThreadRecordStore,
  source: RuntimeWorktreeAgentSource,
  running: boolean,
  now: number
): ThreadState | undefined {
  const { paneKey, worktreeId, agentType, providerSessionId, status } = source
  const thread = openThreadIdentity(paneKey, worktreeId, agentType, providerSessionId)
  if (!thread) {
    return undefined
  }
  const id = threadKey(thread)
  const choice = findThreadRecord(store.records(), thread)?.choice
  // Done clears a snooze, so one that is still there came later.
  const snooze = snoozeOrWake(store, paneKey, status, now)
  if (!snooze && !running && choice?.state === 'done' && choiceHolds(choice, threadTurn(status))) {
    return { id, state: 'done', doneAt: choice.doneAt ?? choice.at }
  }
  return { id, state: 'open', ...snooze, ...(running ? { running: true } : {}) }
}
