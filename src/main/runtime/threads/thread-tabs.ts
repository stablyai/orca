import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { threadKey, type ThreadIdentity, type ThreadRecord } from '#shared/threads/thread-record'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openThreadIdentity } from './open-thread-states'
import type { ThreadsDeps } from './threads-contract'

export type NamedRow = Pick<
  AgentStatusIpcPayload,
  'paneKey' | 'worktreeId' | 'agentType' | 'providerSession'
>

export const threadOfRow = (row: NamedRow): ThreadIdentity | undefined =>
  openThreadIdentity(row.paneKey, row.worktreeId, row.agentType, row.providerSession?.id)

export type ThreadTabs = {
  /** It has a row in `worktree.ps`. */
  isShown: (thread: ThreadIdentity) => boolean
  /** The panes that would resume it once their tab is opened, newest first, though some show other work now. */
  panesOf: (thread: ThreadIdentity) => readonly string[]
}

/** Which threads the tabs of this host show, or hold to resume. */
export function readThreadTabs({ host, agents }: Pick<ThreadsDeps, 'host' | 'agents'>): ThreadTabs {
  const saved = (host.store?.getWorkspaceSessionHostIds() ?? []).flatMap((hostId) => {
    const session = host.store?.getWorkspaceSession(hostId)
    const tabs = new Set(
      Object.values(session?.tabsByWorktree ?? {})
        .flat()
        .map(({ id }) => id)
    )
    return Object.values(session?.sleepingAgentSessionsByPaneKey ?? {}).filter(({ paneKey }) =>
      tabs.has(parsePaneKey(paneKey)?.tabId ?? '')
    )
  })
  const panesByThread = (rows: readonly NamedRow[]) => {
    const panes = new Map<string, string[]>()
    for (const row of rows) {
      const thread = threadOfRow(row)
      if (thread) {
        const key = threadKey(thread)
        panes.set(key, [...(panes.get(key) ?? []), row.paneKey])
      }
    }
    return panes
  }
  const shown = panesByThread(
    // `worktree.ps` hides a restored row until its agent is heard from.
    agents.paneAgentStatuses.list(undefined, saved).filter((row) => !row.restoredUnconfirmed)
  )
  const held = panesByThread(
    saved
      .toSorted((a, b) => b.capturedAt - a.capturedAt)
      .map(({ agent, ...session }) => ({ ...session, agentType: agent }))
  )
  return {
    isShown: (thread) => shown.has(threadKey(thread)),
    panesOf: (thread) => held.get(threadKey(thread)) ?? []
  }
}

/** Its row can be gone from the lists while it still has its tab. */
export function threadStillRuns(
  { agents, records }: Pick<ThreadsDeps, 'agents' | 'records'>,
  { chat, pane, provider }: ThreadRecord
): boolean {
  if (chat) {
    const chats = getStructuredAgentSessionHost()?.deps.store
    return !!chats && !chats.getConversation(chat)
  }
  const identity = agents.readPaneAgentIdentity(pane)
  return (
    !!identity &&
    !identity.ended &&
    // A Claude that moved to the background goes on as another session, which the pane only shows.
    (identity.status.providerSession?.id === provider || identity.executionHost === 'shared') &&
    records.hasLiveTerminalForPaneKey(pane)
  )
}
