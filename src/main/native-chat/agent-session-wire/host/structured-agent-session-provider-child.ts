// Match child endings by generation/fence so stale exits cannot end newer children; conversation state outlives them.

import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionEndedChild,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild,
  StructuredAgentSessionProviderChildIdentity
} from './structured-agent-session-host-types'

type ChildBearer = Pick<StructuredAgentSessionHostSession, 'child' | 'lastEndedChild'> & {
  workChanged?: () => void
  journal: Pick<AgentSessionJournal, 'cursor'>
}

/** Conversation writes use the record fence; provider writes retain the child’s acquisition fence. */
export function structuredAgentSessionConversationFence(
  store: Pick<AgentSessionRecordStore, 'getConversation'>,
  sessionId: string
): number {
  return store.getConversation(sessionId)?.currentFence ?? 0
}

/** Index only successful attaches; failures have no child to remove. */
export function indexProviderChild(
  session: ChildBearer,
  child: StructuredAgentSessionProviderChild
): void {
  if (session.child !== child) {
    session.child?.catalogSource?.release?.()
  }
  session.child = child
  session.workChanged?.()
}

export function markProviderChildStarted(
  session: ChildBearer,
  identity: StructuredAgentSessionProviderChildIdentity,
  permissionMode?: AgentChatPermissionChoice,
  restoresLaunchPrompt?: boolean
): boolean {
  const child = matchingChild(session, identity)
  if (child) {
    if (permissionMode !== undefined) {
      child.permissionMode = permissionMode
    }
    child.restoresLaunchPrompt = restoresLaunchPrompt
    child.phase = 'ready'
    session.workChanged?.()
  }
  return child !== null
}

export function noteProviderChildStartingMcpServers(
  session: ChildBearer,
  identity: StructuredAgentSessionProviderChildIdentity,
  names: readonly string[]
): boolean {
  const child = matchingChild(session, identity)
  if (child) {
    child.startingMcpServers = names
  }
  return child !== null
}

/** Current adapter-held children prove life without PID probes; previous runtimes prove nothing here. */
export function holdsLiveProviderChild(
  session: Pick<ChildBearer, 'child'> | undefined,
  fence: number,
  processLive: (acquisitionGeneration: string) => boolean
): boolean {
  const child = session?.child
  return (
    !!child && child.fence === fence && child.generation !== null && processLive(child.generation)
  )
}

export type ProviderChildSessions = {
  get(sessionId: string): Pick<ChildBearer, 'child'> | undefined
}

export function heldProviderChildReader(
  sessions: ProviderChildSessions,
  adapter: Pick<StructuredAgentSessionAdapter, 'holdsLiveProviderProcess'> | undefined
): (sessionId: string, fence: number) => boolean {
  return (sessionId, fence) =>
    holdsLiveProviderChild(
      sessions.get(sessionId),
      fence,
      (generation) => adapter?.holdsLiveProviderProcess?.(sessionId, generation) === true
    )
}

/** Requested close retains its Stop boundary; spontaneous exit uses the current cursor. */
export function endProviderChild(
  session: ChildBearer,
  ended: Omit<StructuredAgentSessionEndedChild, 'endedAt' | 'startedFor'> & {
    endedAt?: AgentJournalCursor
  }
): boolean {
  if (!recordProviderChildEnd(session, ended)) {
    return false
  }
  session.child = null
  session.workChanged?.()
  return true
}

/** Mark ended for all readers while retaining the child for its own teardown. */
export function recordProviderChildEnd(
  session: ChildBearer,
  ended: Omit<StructuredAgentSessionEndedChild, 'endedAt' | 'startedFor'> & {
    endedAt?: AgentJournalCursor
  }
): boolean {
  const child = matchingChild(session, ended)
  if (!child) {
    return false
  }
  if (ended.rootGone && ended.cause === 'evict' && child.close?.onEvicted) {
    const report = child.close.onEvicted
    child.close.onEvicted = undefined
    report()
  }
  child.catalogSource?.release?.()
  session.lastEndedChild = {
    ...ended,
    ...(child.startedFor === undefined ? {} : { startedFor: child.startedFor }),
    endedAt: ended.endedAt ?? session.journal.cursor()
  }
  session.workChanged?.()
  return true
}

/** Only sends retry failed startup; views/exit recovery must not respawn the same failure. */
export function failedProviderChildStart(
  session: Pick<ChildBearer, 'child' | 'lastEndedChild'>
): StructuredAgentSessionEndedChild | null {
  const ended = session.lastEndedChild
  return !session.child && ended?.duringStartup && ended.cause !== 'user-stop' ? ended : null
}

export function sameProviderChild(
  a: StructuredAgentSessionProviderChildIdentity,
  b: StructuredAgentSessionProviderChildIdentity
): boolean {
  return a.generation === b.generation && a.fence === b.fence
}

/** An on-demand start names the triggering send. An already starting child owns its fence. */
export function failedTaskStart(
  ended: StructuredAgentSessionHostSession['lastEndedChild'],
  request: { fence: number; clientMessageId?: string; undeliveredTaskDispatchId?: string }
): StructuredAgentSessionEndedChild | undefined {
  if (
    !request.undeliveredTaskDispatchId ||
    !ended?.duringStartup ||
    !ended.rootGone ||
    ended.cause !== 'host-stop'
  ) {
    return undefined
  }
  const matches =
    ended.startedFor === undefined
      ? ended.fence === request.fence
      : ended.startedFor === request.clientMessageId
  return matches ? ended : undefined
}

/** The dead child may still be draining. A replacement supersedes it even before a turn. */
export function stillLastProviderChild(
  session: Pick<ChildBearer, 'child' | 'lastEndedChild'> | undefined,
  ended: StructuredAgentSessionEndedChild
): boolean {
  return (
    session?.lastEndedChild === ended && (!session.child || sameProviderChild(session.child, ended))
  )
}

/** This child's root exit is proven and no newer child holds the session: another may start. */
export function providerChildExitProven(
  session: Pick<ChildBearer, 'child' | 'lastEndedChild'> | undefined,
  child: StructuredAgentSessionProviderChildIdentity | null
): boolean {
  const ended = session?.lastEndedChild
  return (
    !!child &&
    !!ended?.rootGone &&
    sameProviderChild(ended, child) &&
    !(session?.child && sameProviderChild(session.child, child))
  )
}

function matchingChild(
  session: ChildBearer,
  identity: StructuredAgentSessionProviderChildIdentity
): StructuredAgentSessionProviderChild | null {
  const { child } = session
  return child && sameProviderChild(child, identity) ? child : null
}
