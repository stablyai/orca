import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionWorkspaceSleepResult } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionConversationLifetime
} from '../host/structured-agent-session-host-types'

import type { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'

import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionConversationDelivery } from '../delivery/structured-agent-session-host-delivery'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type { StructuredAgentSessionCloseWork } from './structured-agent-session-close-work'

/** A caller's last word on stopping one of the workspace's chats, given in that chat's session lane. */
export type WorkspaceChatStopAdmission = (
  sessionId: string,
  work: StructuredAgentSessionCloseWork
) => boolean

type WorkspaceSleepHost = {
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger' | 'hasOpenDispatch' | 'now'>
  tasks: StructuredAgentSessionTaskQueue
  lifetime: Pick<StructuredAgentSessionConversationLifetime, 'closeForWorkspaceSleep'>
  sessions: StructuredAgentSessionConversations
  deliveryRunning: (sessionId: string) => boolean
  childWorkIncomplete: (sessionId: string) => boolean
  publishRecordNotes: (sessionId: string) => void
}

export function createStructuredAgentSessionWorkspaceSleeper(
  readHost: () => Pick<WorkspaceSleepHost, 'deps' | 'tasks' | 'lifetime' | 'sessions'> & {
    clientDelivery: Pick<
      StructuredAgentSessionClientDelivery,
      'childWorkIncomplete' | 'publishRecordNotes'
    >
    conversationDelivery: Pick<StructuredAgentSessionConversationDelivery, 'loop'>
    runtimeState: Pick<StructuredAgentSessionHostRuntimeState, 'startFlights'>
  }
) {
  const sleep = (
    workspaceId: string,
    markAsleep?: boolean,
    admit?: WorkspaceChatStopAdmission,
    member?: (sessionId: string) => boolean
  ) => {
    const host = readHost()
    return sleepStructuredAgentSessionWorkspace(
      {
        deps: host.deps,
        tasks: host.tasks,
        lifetime: host.lifetime,
        sessions: host.sessions,
        // Starts registered after Stop are newer work.
        deliveryRunning: (id) =>
          host.conversationDelivery.loop.isRunning(id) || host.runtimeState.startFlights.has(id),
        childWorkIncomplete: host.clientDelivery.childWorkIncomplete,
        publishRecordNotes: host.clientDelivery.publishRecordNotes
      },
      workspaceId,
      markAsleep,
      admit,
      member
    )
  }
  /** Chats still being created in a local workspace, which this Sleep would stop too. */
  const pendingChats = (workspaceId: string): string[] =>
    readHost().tasks.pendingMembers(workspaceId, LOCAL_EXECUTION_HOST_ID)
  return Object.assign(sleep, { pendingChats })
}

type WorkspaceSleepVerdict = { stopped: true } | { stopped: false; fence: number } | null

/** Return only this call’s current proven stops; markAsleep marks exactly those receipts. `member`
 *  keeps the sleep to one tab list's chats (a teammate's own in a shared agent's Home). */
export async function sleepStructuredAgentSessionWorkspace(
  host: WorkspaceSleepHost,
  workspaceId: string,
  markAsleep = false,
  admit?: WorkspaceChatStopAdmission,
  member: (sessionId: string) => boolean = () => true
): Promise<AgentSessionWorkspaceSleepResult> {
  let records: ReturnType<StructuredAgentSessionHostDeps['store']['listConversations']>
  try {
    records = host.deps.store.listConversations()
  } catch (error) {
    host.deps.logger.warn('workspace chat inventory failed', {
      scope: 'workspace-chat-inventory',
      workspaceId,
      error
    })
    return { stoppedSessionIds: [], failures: [{ reason: 'inventory-unavailable' }] }
  }
  const belongs = (location: AgentSessionExecutionLocation): boolean =>
    location.workspaceId === workspaceId && location.executionHostId === LOCAL_EXECUTION_HOST_ID
  const candidates = new Set([
    ...records.filter((record) => belongs(record.location)).map((record) => record.sessionId),
    ...host.tasks.pendingMembers(workspaceId, LOCAL_EXECUTION_HOST_ID)
  ])
  const sessionIds = [...candidates].filter(member)
  // async converts synchronous close failures to rejections while admitting every close immediately.
  const stops = await Promise.allSettled(
    sessionIds.map(async (sessionId) => {
      const stop = await host.lifetime.closeForWorkspaceSleep(
        sessionId,
        workspaceId,
        LOCAL_EXECUTION_HOST_ID,
        admit && ((work) => admit(sessionId, work))
      )
      return host.tasks.serialize(sessionId, async () => {
        const record = host.deps.store.getConversation(sessionId)
        if (
          !stop ||
          !record ||
          !belongs(record.location) ||
          record.currentFence !== stop.fence ||
          host.deps.store.admittedSendCount(sessionId) !== stop.admittedSends
        ) {
          return null
        }
        if (!stop.stopped) {
          return { stopped: false as const, fence: record.currentFence }
        }
        return settleWorkspaceSleepChat(host, sessionId, true, markAsleep)
      })
    })
  )
  const stoppedSessionIds: string[] = []
  const failures: NonNullable<AgentSessionWorkspaceSleepResult['failures']> = []
  for (const [index, stop] of stops.entries()) {
    const sessionId = sessionIds[index]
    if (stop.status === 'rejected') {
      host.deps.logger.warn('workspace chat stop receipt could not be decided', {
        scope: 'workspace-chat-receipt',
        sessionId,
        error: stop.reason
      })
      failures.push({ sessionId, reason: 'stop-unverifiable' })
    } else if (stop.value?.stopped) {
      stoppedSessionIds.push(sessionId)
    } else if (
      stop.value &&
      host.deps.store.getConversation(sessionId)?.currentFence === stop.value.fence
    ) {
      failures.push({ sessionId, reason: 'stop-unverifiable' })
    }
  }
  return failures.length > 0 ? { stoppedSessionIds, failures } : { stoppedSessionIds }
}

async function settleWorkspaceSleepChat(
  host: WorkspaceSleepHost,
  sessionId: string,
  stopped: boolean,
  markAsleep: boolean
): Promise<WorkspaceSleepVerdict> {
  const current = host.deps.store.getRecord(sessionId)
  if (!current) {
    const conversation = host.deps.store.getConversation(sessionId)
    return conversation ? { stopped: false, fence: conversation.currentFence } : null
  }
  if (!stopped) {
    return { stopped: false, fence: current.lease.runtimeFence }
  }
  const journal = host.sessions.get(sessionId)?.journal
  const settle = async (): Promise<WorkspaceSleepVerdict> => {
    const pending = await journal?.reads.pendingSubmissions()
    // Stop queues its own end report, so judge work by state rather than lane occupancy.
    const quiet = (record: AgentSessionRecord): boolean => {
      const session = host.sessions.get(sessionId)
      return !(
        session?.child ||
        host.tasks.hasPendingAttach(sessionId) ||
        host.deliveryRunning(sessionId) ||
        host.childWorkIncomplete(sessionId) ||
        pending?.length ||
        host.deps.hasOpenDispatch?.(record)
      )
    }
    if (!markAsleep) {
      return quiet(current) ? { stopped: true } : null
    }
    let marked = false
    const now = host.deps.now?.() ?? Date.now()
    const changed = new Error('workspace sleep was superseded')
    try {
      const result = await host.deps.store.updateRecord(
        sessionId,
        { kind: 'sleep', now, fence: current.lease.runtimeFence },
        () => {
          if (!quiet(host.deps.store.requireWritableRecord(sessionId))) {
            throw changed
          }
        }
      )
      marked = result !== null
    } catch (error) {
      if (error !== changed) {
        throw error
      }
    }
    if (marked) {
      host.publishRecordNotes(sessionId)
    }
    return marked ? { stopped: true } : null
  }
  return journal ? journal.readInOrder(settle) : settle()
}

/** Archive a settled background run inside its lane, then stop its unloaded live child. */
export function createStructuredAgentSessionIdleArchiver(
  collaborators: () => {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'adapter'>
    lifetime: Pick<StructuredAgentSessionConversationLifetime, 'stopAgent'>
    sessions: StructuredAgentSessionConversations
    conversationDelivery: StructuredAgentSessionConversationDelivery
    runtimeState: StructuredAgentSessionHostRuntimeState
    clientDelivery: StructuredAgentSessionClientDelivery
    serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  }
) {
  return async (
    id: string,
    archive: (record: AgentSessionRecord) => Promise<boolean>
  ): Promise<boolean> => {
    const c = collaborators()
    await c.conversationDelivery.loop.whenParked(id)
    return c.serialize(id, async () => {
      const record = c.deps.store.getRecord(id)
      const session = c.sessions.get(id)
      if (
        !record ||
        !session?.child ||
        session.child.phase === 'starting' ||
        c.runtimeState.hasDeliveryWork(id) ||
        c.clientDelivery.childWorkOpen(id) ||
        c.deps.adapter.holdsDispatch?.(id) === true
      ) {
        return false
      }
      const work = await c.clientDelivery.readCurrentWork(id)
      const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
      if (
        work?.activeTurn() ||
        work?.hasActionablePrompt() ||
        submissions.some(isQueuedAgentJournalSubmission)
      ) {
        return false
      }
      const archived = await archive(record)
      if (archived && c.sessions.get(id)?.child) {
        await c.lifetime.stopAgent(id, { cause: 'evict', resting: true })
      }
      return archived
    })
  }
}
