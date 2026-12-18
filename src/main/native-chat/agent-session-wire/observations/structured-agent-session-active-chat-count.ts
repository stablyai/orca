import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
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
async function countActiveChats(host: ChatActivity): Promise<number | null> {
  const { sessions, runtimeState } = host
  const ids = sessions.loadedSessionIds()
  const sampledIds = new Set(ids)
  const samples = await Promise.all(ids.map((id) => sampleChatActivity(host, id)))
  const currentIds = sessions.loadedSessionIds()
  // Each journal read validates its own answer. Validate all idle answers together too: an
  // earlier chat can start while another chat's journal read has yet to finish.
  if (
    ids.length !== currentIds.length ||
    currentIds.some((id) => !sampledIds.has(id)) ||
    samples.some((sample) => !sample.active && !sample.stillIdle())
  ) {
    return null
  }
  return runtimeState.startFlights.countWith(
    samples.filter((sample) => sample.active).map(({ id }) => id)
  )
}

async function sampleChatActivity(host: ChatActivity, id: string) {
  const { conversationDelivery, runtimeState, sessions, deps } = host
  const pending = () =>
    conversationDelivery.hasPendingWake(id) ||
    runtimeState.executing(id) ||
    deps.journalDatabase.isSessionActive(id) ||
    host.clientDelivery.childWorkOpen(id)
  const session = sessions.get(id)
  const child = session?.child
  if (pending()) {
    return { id, active: true as const }
  }
  const unchanged =
    child && session ? unchangedStructuredAgentSessionChild(session, child) : () => !session?.child
  const stillIdle = () => sessions.get(id) === session && unchanged() && !pending()
  if (!child) {
    return { id, active: false as const, stillIdle }
  }
  const work = await readHostStructuredAgentSessionWork({ store: deps.store, sessions }, id, {
    kind: 'child-work'
  })
  return work.activeTurn || work.actionablePrompt || work.goalContinues || pending()
    ? { id, active: true as const }
    : { id, active: false as const, stillIdle }
}
