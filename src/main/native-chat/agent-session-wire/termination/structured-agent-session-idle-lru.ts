import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

export type IdleChildLruCapOption = number | null | (() => number | null)

export type IdleChildLruDeps = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    lastActivityAt: (sessionId: string) => number | undefined
    touch: (sessionId: string) => void
  }
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  now: () => number
  confirmIdle: (sessionId: string) => Promise<AgentSessionIdleConfirmation> | undefined
  stopAgent: (sessionId: string) => Promise<void>
  closeConversation: (sessionId: string) => Promise<boolean>
  viewed?: (sessionId: string) => boolean
}

type OwesWorkFn = (
  sessionId: string,
  session: StructuredAgentSessionHostSession
) => Promise<boolean>

/** Preserve explicit "Never" (idleMs === null) unless an explicit maxIdleChildren cap was configured. */
export function resolveIdleChildCap(
  configured: IdleChildLruCapOption | undefined,
  agentIdleMs: number | null
): number | null {
  if (configured === undefined) {
    return agentIdleMs === null ? null : DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN
  }
  const value = typeof configured === 'function' ? configured() : configured
  if (value === null || !Number.isFinite(value) || value < 0) {
    return null
  }
  return Math.floor(value)
}

function isEligibleIdleCandidateSync(
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  viewed?: (sessionId: string) => boolean,
  syncBusy?: (sessionId: string) => boolean
): boolean {
  return (
    session.child !== null &&
    session.child.phase !== 'starting' &&
    session.child.close === undefined &&
    viewed?.(sessionId) !== true &&
    syncBusy?.(sessionId) !== true
  )
}

export function countReadyUnviewedChildren(
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  viewed?: (sessionId: string) => boolean,
  syncBusy?: (sessionId: string) => boolean
): number {
  let count = 0
  for (const [sessionId, session] of sessions) {
    if (isEligibleIdleCandidateSync(sessionId, session, viewed, syncBusy)) {
      count += 1
    }
  }
  return count
}

/** Return the oldest idle, unviewed, ready children exceeding `cap`, sorted oldest `lastActivityAt` first. */
export async function collectIdleChildLruOverflow(
  deps: Pick<IdleChildLruDeps, 'sessions' | 'now' | 'viewed'>,
  cap: number,
  owesWork: OwesWorkFn,
  syncBusy?: (sessionId: string) => boolean
): Promise<string[]> {
  const preFiltered: {
    sessionId: string
    session: StructuredAgentSessionHostSession
    order: number
  }[] = []
  let order = 0
  for (const [sessionId, session] of deps.sessions) {
    if (isEligibleIdleCandidateSync(sessionId, session, deps.viewed, syncBusy)) {
      preFiltered.push({ sessionId, session, order: order++ })
    }
  }
  if (preFiltered.length <= cap) {
    return []
  }
  const now = deps.now()
  const checked = await Promise.all(
    preFiltered.map(async (entry) => {
      try {
        if (await owesWork(entry.sessionId, entry.session)) {
          return null
        }
        const lastActivityAt = deps.sessions.lastActivityAt(entry.sessionId) ?? now
        return { sessionId: entry.sessionId, lastActivityAt, order: entry.order }
      } catch {
        return null
      }
    })
  )
  const candidates = checked.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  if (candidates.length <= cap) {
    return []
  }
  candidates.sort((a, b) => a.lastActivityAt - b.lastActivityAt || a.order - b.order)
  return candidates.slice(0, candidates.length - cap).map((entry) => entry.sessionId)
}

/** Evict a single LRU overflow candidate with confirmIdle outside serialization and rechecks inside. */
export async function evictIdleChildLruCandidate(
  deps: IdleChildLruDeps,
  sessionId: string,
  canEvict: () => boolean,
  owesWork: OwesWorkFn,
  syncBusy?: (sessionId: string) => boolean
): Promise<void> {
  const unconfirmed: RunningChild | null = await deps.serialize(sessionId, async () => {
    if (!canEvict()) {
      return null
    }
    const session = deps.sessions.get(sessionId)
    if (!session || !isEligibleIdleCandidateSync(sessionId, session, deps.viewed, syncBusy)) {
      return null
    }
    if (await owesWork(sessionId, session)) {
      deps.sessions.touch(sessionId)
      return null
    }
    if (!canEvict() || !isEligibleIdleCandidateSync(sessionId, session, deps.viewed, syncBusy)) {
      return null
    }
    return session.child
  })
  if (!unconfirmed) {
    return
  }
  const answer = (await deps.confirmIdle(sessionId)) ?? 'idle'
  if (answer === 'unknown') {
    return
  }
  await deps.serialize(sessionId, async () => {
    if (answer !== 'idle') {
      if (deps.sessions.get(sessionId)?.child === unconfirmed) {
        deps.sessions.touch(sessionId)
      }
      return
    }
    if (!canEvict()) {
      return
    }
    const session = deps.sessions.get(sessionId)
    if (
      !session ||
      session.child !== unconfirmed ||
      !isEligibleIdleCandidateSync(sessionId, session, deps.viewed, syncBusy)
    ) {
      return
    }
    if (await owesWork(sessionId, session)) {
      deps.sessions.touch(sessionId)
      return
    }
    if (
      !canEvict() ||
      deps.sessions.get(sessionId) !== session ||
      session.child !== unconfirmed ||
      !isEligibleIdleCandidateSync(sessionId, session, deps.viewed, syncBusy)
    ) {
      return
    }
    await deps.stopAgent(sessionId)
    await deps.closeConversation(sessionId)
  })
}

export async function enforceIdleChildLruCap(
  deps: IdleChildLruDeps & {
    isDisposed: () => boolean
    maxIdleChildren?: IdleChildLruCapOption
    logger: StructuredAgentSessionLogger
  },
  idleWindow: () => number | null,
  owesWork: OwesWorkFn,
  syncBusy: (sessionId: string) => boolean
): Promise<void> {
  const canEvict = (): boolean =>
    !deps.isDisposed() && resolveIdleChildCap(deps.maxIdleChildren, idleWindow()) !== null
  const cap = resolveIdleChildCap(deps.maxIdleChildren, idleWindow())
  if (cap === null || deps.isDisposed()) {
    return
  }
  const overflow = await collectIdleChildLruOverflow(deps, cap, owesWork, syncBusy)
  if (overflow.length === 0) {
    return
  }
  await Promise.allSettled(
    overflow.map((sessionId) =>
      evictIdleChildLruCandidate(deps, sessionId, canEvict, owesWork, syncBusy).catch(
        (error: unknown) =>
          deps.logger.warn('an idle LRU eviction step failed', {
            scope: 'idle-sweep',
            sessionId,
            error
          })
      )
    )
  )
}
