// Coordinates explicit bot child reload requests without interrupting active turns or in-flight starts.
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import {
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads
} from '../termination/structured-agent-session-idle-sweep'
import {
  structuredAgentSessionChildOwesWakeUp,
  structuredAgentSessionChildOwesWork
} from '../recovery/structured-agent-session-outgrown-child'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'

type SessionReloadOutcome = 'reloaded' | 'deferred' | 'notRunning'
type KeptLaunchOutgrownResult = ReturnType<
  NonNullable<StructuredAgentSessionHostDeps['adapter']['keptLaunchOutgrown']>
>

type PendingReloadEntry = {
  /** Exact child bound when deferred; null when deferred during a pre-child start flight. */
  child: StructuredAgentSessionProviderChild | null
  scheduled: boolean
  recheck: boolean
}

type ReloadWorkSource = StructuredAgentSessionChildWorkReads & {
  childWork: () => readonly AgentChildWorkView[] | undefined
}

type PendingSessionReloadsInput = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  delivering: (sessionId: string) => boolean
  startingFlight: (sessionId: string) => boolean
  readStopping: (sessionId: string) => Promise<boolean>
  retainedWork: (sessionId: string) => ReloadWorkSource
  keptLaunchOutgrown?: (
    sessionId: string,
    owesWork: () => Promise<boolean>
  ) => KeptLaunchOutgrownResult
  stopReloadAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
  isDisposed: () => boolean
  logger: StructuredAgentSessionHostDeps['logger']
}

async function retireIdleReloadChild(
  input: PendingSessionReloadsInput,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  child: StructuredAgentSessionProviderChild
): Promise<'reloaded' | 'busy'> {
  if (await input.readStopping(sessionId)) {
    return 'busy'
  }
  if (child.close) {
    // Omit `onlyIf`: stopStructuredAgentSessionAgentUnderSerialize skips when `onlyIf && child.close`.
    await input.stopReloadAgent(sessionId).catch((error: unknown) =>
      input.logger.warn('retrying bot child close failed', {
        scope: 'bot-reload',
        sessionId,
        error
      })
    )
    return input.sessions.get(sessionId)?.child !== child ? 'reloaded' : 'busy'
  }
  if (input.delivering(sessionId)) {
    return 'busy'
  }
  const { submission } = await session.journal.reads.input({ kind: 'first-queued' })
  if (submission) {
    return 'busy'
  }
  const workReads = input.retainedWork(sessionId)
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const work = await workReads.currentWork()
  const owes = () =>
    work?.working === true ||
    structuredAgentSessionChildHasOpenWork(workReads, work) ||
    structuredAgentSessionChildOwesWakeUp(work?.newestTurnCompletedAt, workReads.childWork())
  if (owes()) {
    return 'busy'
  }
  const kept = await input.keptLaunchOutgrown?.(
    sessionId,
    async () =>
      input.delivering(sessionId) ||
      (await structuredAgentSessionChildOwesWork(input.retainedWork(sessionId)))
  )
  if (kept === false || kept === 'pending' || !unchanged()) {
    return 'busy'
  }
  await input
    .stopReloadAgent(sessionId, () => unchanged() && !input.delivering(sessionId) && !owes())
    .catch((error: unknown) =>
      input.logger.warn('reloading a bot child failed', {
        scope: 'bot-reload',
        sessionId,
        error
      })
    )
  return input.sessions.get(sessionId)?.child !== child ? 'reloaded' : 'busy'
}

export function createPendingSessionReloads(input: PendingSessionReloadsInput) {
  const pending = new Map<string, PendingReloadEntry>()

  const isPendingForChild = (
    sessionId: string,
    child: StructuredAgentSessionProviderChild
  ): boolean => {
    const entry = pending.get(sessionId)
    if (!entry) {
      return false
    }
    if (entry.child === null) {
      entry.child = child
      return true
    }
    if (entry.child === child) {
      return true
    }
    // A newer child has already replaced the one targeted by the reload request.
    pending.delete(sessionId)
    return false
  }

  const markDeferred = (
    sessionId: string,
    child: StructuredAgentSessionProviderChild | null
  ): void => {
    const existing = pending.get(sessionId)
    if (existing) {
      existing.child = child
      return
    }
    pending.set(sessionId, { child, scheduled: false, recheck: false })
  }

  const reloadSession = (sessionId: string): Promise<SessionReloadOutcome> => {
    if (input.isDisposed()) {
      return Promise.resolve('notRunning')
    }
    // Defer without blocking on an in-flight acquisition holding the chat lane.
    if (!input.sessions.get(sessionId)?.child && input.startingFlight(sessionId)) {
      markDeferred(sessionId, null)
      return Promise.resolve('deferred')
    }
    return input.serialize(sessionId, async () => {
      if (input.isDisposed()) {
        return 'notRunning'
      }
      const session = input.sessions.get(sessionId)
      const starting = input.startingFlight(sessionId)
      const child = session?.child ?? null
      if (!child && !starting) {
        pending.delete(sessionId)
        return 'notRunning'
      }
      if (!session || !child || starting || (!child.close && child.phase === 'starting')) {
        markDeferred(sessionId, child)
        return 'deferred'
      }
      const outcome = await retireIdleReloadChild(input, sessionId, session, child)
      if (outcome === 'reloaded') {
        pending.delete(sessionId)
        return 'reloaded'
      }
      markDeferred(sessionId, child)
      return 'deferred'
    })
  }

  const runRetry = async (sessionId: string, entry: PendingReloadEntry): Promise<void> => {
    let keep = false
    let threw = false
    try {
      if (input.isDisposed() || pending.get(sessionId) !== entry) {
        return
      }
      if (!input.sessions.get(sessionId)?.child && input.startingFlight(sessionId)) {
        keep = true
        return
      }
      keep = await input.serialize(sessionId, async () => {
        if (input.isDisposed() || pending.get(sessionId) !== entry) {
          return false
        }
        const session = input.sessions.get(sessionId)
        const child = session?.child ?? null
        if (!session || !child) {
          return input.startingFlight(sessionId)
        }
        if (!isPendingForChild(sessionId, child)) {
          return false
        }
        if (input.startingFlight(sessionId) || (!child.close && child.phase === 'starting')) {
          return true
        }
        return (await retireIdleReloadChild(input, sessionId, session, child)) === 'busy'
      })
    } catch (error) {
      threw = true
      throw error
    } finally {
      if (pending.get(sessionId) === entry) {
        if (input.isDisposed() || (!threw && !keep)) {
          pending.delete(sessionId)
        } else {
          entry.scheduled = false
          if (threw) {
            entry.recheck = false
          } else if (entry.recheck) {
            entry.recheck = false
            scheduleRetry(sessionId, entry)
          }
        }
      }
    }
  }

  const scheduleRetry = (sessionId: string, entry: PendingReloadEntry): void => {
    entry.scheduled = true
    void runRetry(sessionId, entry).catch((error: unknown) => {
      input.logger.warn('retrying deferred bot reload failed', {
        scope: 'bot-reload',
        sessionId,
        error
      })
    })
  }

  const retryIfPending = (sessionId: string): void => {
    const entry = input.isDisposed() ? undefined : pending.get(sessionId)
    if (!entry) {
      return
    }
    if (entry.scheduled) {
      entry.recheck = true
      return
    }
    scheduleRetry(sessionId, entry)
  }

  return {
    reloadSession,
    isPendingForChild,
    hasPending: (sessionId: string) => pending.has(sessionId),
    retryIfPending,
    clear: (sessionId: string) => void pending.delete(sessionId),
    dispose: () => pending.clear()
  }
}
