import { useMemo, useState } from 'react'
import { sameConversationIdentityFact } from '@/lib/agent-session/identity/pane-tab-conversation-resolution'
import { createPaneRecordTabIndex } from '@/lib/agent-session/identity/pane-conversation-record-index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { isLaunchRow, type SidebarThread } from './thread-record'

type Sources = Pick<
  AppState,
  'agentConversationsByPaneKey' | 'agentStatusByPaneKey' | 'pendingStartupByTabId'
>
type Sessions = ReadonlyMap<string, string>

const NO_SESSIONS: Sessions = new Map()
const noSessions = () => NO_SESSIONS

function createSessionReader() {
  const index = createPaneRecordTabIndex<Sources['agentConversationsByPaneKey'][string]>(
    (paneKey) => parsePaneKey(paneKey)?.tabId ?? null,
    sameConversationIdentityFact
  )
  return (sources: Sources, { tab, worktree, repo, agentType }: SidebarThread) => {
    const { agentConversationsByPaneKey: conversations, pendingStartupByTabId } = sources
    const host = getWorktreeExecutionHostId(worktree, repo ?? undefined)
    let session: string | undefined
    let exited = false
    for (const key of index.keysForTab(conversations, tab.id)) {
      const identity = conversations[key]
      if (
        identity.worktreeId !== worktree.id ||
        identity.agent !== agentType ||
        identity.executionHostId !== host
      ) {
        continue
      }
      // An agent that reported and then left keeps its conversation, but only its shell is open.
      const live = sources.agentStatusByPaneKey.get(key)
      if (identity.firstStateStartedAt !== undefined && !live) {
        exited = true
        continue
      }
      // The conversation can still name the session of an agent that ran here before this one.
      const id = (live ?? identity).providerSession?.id
      if (!id) {
        continue
      }
      if (session && session !== id) {
        // Split panes ran different sessions, so the tab names neither.
        return null
      }
      session = id
    }
    return (
      session ??
      pendingStartupByTabId[tab.id]?.resumeProviderSession?.id ??
      (exited ? null : undefined)
    )
  }
}

/** Undefined when the change could be to any tab. */
function changedTabs(next: Sources, old: Sources): Iterable<string> | undefined {
  const reports = next.agentStatusByPaneKey.sessionTabChangesSince(old.agentStatusByPaneKey)
  const panes = readRecordChanges(next.agentConversationsByPaneKey, old.agentConversationsByPaneKey)
  const startups = readRecordChanges(next.pendingStartupByTabId, old.pendingStartupByTabId)
  if (!reports || panes?.kind === 'full-resync' || startups?.kind === 'full-resync') {
    return undefined
  }
  // Most writes are status updates that move no session.
  if (!panes && !startups) {
    return reports
  }
  const tabs = new Set([...reports, ...(startups?.keys ?? [])])
  for (const key of panes?.keys ?? []) {
    const tabId = parsePaneKey(key)?.tabId
    if (tabId) {
      tabs.add(tabId)
    }
  }
  return tabs
}

function createSessionSelector(
  launches: ReadonlyMap<string, SidebarThread>,
  read: ReturnType<typeof createSessionReader>,
  known: Map<string, string>
) {
  let previous: Sources | undefined
  let sessions = NO_SESSIONS
  return (sources: Sources) => {
    if (sources === previous) {
      return sessions
    }
    const changed = previous && changedTabs(sources, previous)
    previous = sources
    let next: Map<string, string> | undefined
    for (const tabId of changed ?? launches.keys()) {
      const row = launches.get(tabId)
      if (!row) {
        continue
      }
      const found = read(sources, row)
      // The startup can be consumed a moment before the pane's conversation is recorded.
      const session = found === undefined ? known.get(tabId) : found
      if (session) {
        known.set(tabId, session)
      } else {
        known.delete(tabId)
      }
      if (sessions.get(tabId) === (session ?? undefined)) {
        continue
      }
      next ??= new Map(sessions)
      if (session) {
        next.set(tabId, session)
      } else {
        next.delete(tabId)
      }
    }
    sessions = next ?? sessions
    return sessions
  }
}

/** The session each launched tab resumes, known before its agent reports. Keyed by tab. */
export function useResumingSessions(threads: SidebarThread[]): Sessions {
  const [read] = useState(createSessionReader)
  const [known] = useState(() => new Map<string, string>())
  const select = useMemo(() => {
    const launches = new Map(threads.filter(isLaunchRow).map((row) => [row.tab.id, row]))
    for (const tabId of known.keys()) {
      if (!launches.has(tabId)) {
        known.delete(tabId)
      }
    }
    return launches.size ? createSessionSelector(launches, read, known) : undefined
  }, [threads, read, known])
  return useAppStoreFieldsWhen(
    select !== undefined,
    ['agentConversationsByPaneKey', 'agentStatusByPaneKey', 'pendingStartupByTabId'],
    select ?? noSessions,
    NO_SESSIONS
  )
}
