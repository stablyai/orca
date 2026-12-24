import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentConversationKind } from '../../../shared/agent-conversations/agent-conversation-contracts'
import {
  conversationRecordReader,
  lineageLiveSession,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { AgentSessionRecordStore } from '../agent-session/records/agent-session-record-store'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  isPaneSleepRecord,
  type SleepingAgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-resume'

type NativeIdRow = {
  kind: AgentConversationKind
  orcaSessionId: string | null
  paneKey: string
  /** The `worktree.ps` row's own provider session, as its hook row or saved sleep record names it. */
  providerSessionId?: string
}

/** A listed agent's provider session id (Claude session UUID, Codex thread id); null when unknown. */
export type NativeSessionIdOf = (row: NativeIdRow) => string | null

/** The id the chat's provider uses now: the head of the live session's handle chain, after any
 *  /clear. Null before the provider answered, or when the lineage can't be read. */
export function chatNativeSessionId(
  store: AgentSessionRecordReader | null,
  orcaSessionId: string
): string | null {
  const live = store ? lineageLiveSession(store, orcaSessionId) : null
  return live ? (activeProviderContext(live).head?.handle.nativeId ?? null) : null
}

/** A terminal agent's provider session id, from the status row of its pane that names it. A pane
 *  may keep rows of an earlier agent, so without an Orca session ID no row is known to be its own. */
export function terminalNativeSessionId(
  statuses: readonly { orcaSessionId?: string | null; providerSession?: { id: string } }[],
  orcaSessionId: string | null
): string | null {
  if (!orcaSessionId) {
    return null
  }
  const own = statuses.find(
    (status) => status.providerSession && status.orcaSessionId === orcaSessionId
  )
  return own?.providerSession?.id ?? null
}

/** A terminal agent's provider session id through its persisted provider key: a live row of that
 *  key, else the saved sleep record of the same complete key. After a restart a slept pane has no
 *  hook row, and another record in the pane must not lend its id, so the key, not the pane, picks it. */
export async function terminalSavedNativeSessionId(
  orcaSessionId: string,
  readSleeping: () => Readonly<Record<string, SleepingAgentSessionRecord>>
): Promise<string | null> {
  // Metadata only: the transcript lookup refuses WSL keys on Windows, a correlation id needs no path.
  // Only a slept pane's record counts, as in `agent list`: a live or quit checkpoint is recovery.
  const sleptPanes = () =>
    Object.fromEntries(
      Object.entries(readSleeping()).filter(([, record]) => isPaneSleepRecord(record))
    )
  return agentHookServer.terminalAgentProviderSessionId(orcaSessionId, sleptPanes)
}

/** Reads records only, as resolution does; it never starts or wakes an agent. */
export async function createNativeSessionIdReader(runtime: {
  openAgentSessionRecordStore(): Promise<AgentSessionRecordStore>
}): Promise<NativeSessionIdOf> {
  const store =
    readAgentSessionRecordStore() ??
    (await runtime
      .openAgentSessionRecordStore()
      .then(conversationRecordReader)
      .catch(() => null))
  return (row) => {
    if (row.kind === 'chat') {
      return row.orcaSessionId ? chatNativeSessionId(store, row.orcaSessionId) : null
    }
    // The row's own id also covers a slept pane known only from its saved record.
    return (
      row.providerSessionId ??
      terminalNativeSessionId(
        agentHookServer.getPublicStatusSnapshotForPane(row.paneKey),
        row.orcaSessionId
      )
    )
  }
}
