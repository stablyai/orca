import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork } from './structured-agent-session-read-work'

type ChatActivity = {
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'journalDatabase'>
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    loadedSessionIds(): string[]
  }
  runtimeState: Pick<StructuredAgentSessionHostRuntimeState, 'executing' | 'startFlights'>
  conversationDelivery: { hasPendingWake(sessionId: string): boolean }
  clientDelivery: { childWorkOpen(sessionId: string): boolean }
}

export function createChatSessionCounts(host: () => ChatActivity) {
  return {
    loaded: () => {
      const { runtimeState, sessions } = host()
      return runtimeState.startFlights.countWith(sessions.loadedSessionIds())
    },
    active: () => countActiveChats(host())
  }
}

/** Include pending delivery, but not providers retained after their work settles. */
async function countActiveChats(host: ChatActivity): Promise<number> {
  const active = await Promise.all(
    host.sessions
      .loadedSessionIds()
      .map(async (id) => ((await hasUpdateBlockingWork(host, id)) ? id : null))
  )
  return host.runtimeState.startFlights.countWith(active.filter((id) => id !== null))
}

async function hasUpdateBlockingWork(host: ChatActivity, sessionId: string): Promise<boolean> {
  const { conversationDelivery, runtimeState, sessions, deps } = host
  const pending = () =>
    conversationDelivery.hasPendingWake(sessionId) || runtimeState.executing(sessionId)
  if (pending()) {
    return true
  }
  const child = sessions.get(sessionId)?.child
  if (!child) {
    return false
  }
  const work = await readHostStructuredAgentSessionWork(
    { store: deps.store, sessions },
    sessionId,
    { kind: 'child-work' }
  )
  return (
    pending() ||
    sessions.get(sessionId)?.child !== child ||
    deps.journalDatabase.isSessionActive(sessionId) ||
    work.activeTurn ||
    work.actionablePrompt ||
    host.clientDelivery.childWorkOpen(sessionId)
  )
}
