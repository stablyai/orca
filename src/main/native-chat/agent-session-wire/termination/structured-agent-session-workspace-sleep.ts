import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionMovePauseRefusal,
  AgentSessionWorkspaceSleepResult
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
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
import {
  judgeStructuredAgentSessionMovePause,
  type StructuredAgentSessionMovePauseVerdict
} from './structured-agent-session-move-pause-verdict'
import type { StructuredAgentSessionCloseWork } from './structured-agent-session-close-work'
import {
  readStructuredAgentSessionMoveBlockingChats,
  structuredAgentSessionMoveBlock
} from './structured-agent-session-move-chat-work'

/** A caller's last word on stopping one of the workspace's chats, given in that chat's session lane. */
export type WorkspaceChatStopAdmission = (
  sessionId: string,
  work: StructuredAgentSessionCloseWork
) => boolean

type WorkspaceSleepHost = {
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'adapter' | 'logger' | 'hasOpenDispatch' | 'now'
  >
  tasks: StructuredAgentSessionTaskQueue
  lifetime: Pick<StructuredAgentSessionConversationLifetime, 'closeForWorkspaceSleep'>
  sessions: StructuredAgentSessionConversations
  deliveryRunning: (sessionId: string) => boolean
  childWorkIncomplete: (sessionId: string) => boolean
  publishRecordNotes: (sessionId: string) => void
  moveBlock: (
    sessionId: string,
    work: StructuredAgentSessionCloseWork
  ) => ReturnType<typeof structuredAgentSessionMoveBlock>
  judgeMovePause: (sessionId: string) => Promise<StructuredAgentSessionMovePauseVerdict>
}

export function createStructuredAgentSessionWorkspaceSleeper(
  readHost: () => Pick<WorkspaceSleepHost, 'deps' | 'tasks' | 'lifetime' | 'sessions'> & {
    clientDelivery: Pick<
      StructuredAgentSessionClientDelivery,
      'childWorkIncomplete' | 'publishRecordNotes'
    >
    conversationDelivery: Pick<StructuredAgentSessionConversationDelivery, 'loop'>
    runtimeState: Pick<
      StructuredAgentSessionHostRuntimeState,
      'startFlights' | 'probeRecord' | 'hasDeliveryWork' | 'acquireAborts'
    >
  }
) {
  const sleep = (
    workspaceId: string,
    markAsleep?: boolean,
    admit?: WorkspaceChatStopAdmission,
    member?: (sessionId: string) => boolean,
    projectMove?: boolean
  ) => {
    const host = readHost()
    const { store, adapter } = host.deps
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
        publishRecordNotes: host.clientDelivery.publishRecordNotes,
        moveBlock: (id, work) => structuredAgentSessionMoveBlock(host, id, work.state),
        judgeMovePause: (id) =>
          judgeStructuredAgentSessionMovePause(
            {
              store,
              adapter,
              sessions: host.sessions,
              starting: (sessionId) => host.runtimeState.startFlights.has(sessionId),
              probeRecord: (record) => host.runtimeState.probeRecord(record)
            },
            id
          )
      },
      workspaceId,
      markAsleep,
      admit,
      member,
      projectMove
    )
  }
  /** Chats still being created in a local workspace, which this Sleep would stop too. */
  const pendingChats = (workspaceId: string): string[] =>
    readHost().tasks.pendingMembers(workspaceId, LOCAL_EXECUTION_HOST_ID)
  /** Chats of these workspaces a project move must wait for, as its pause would judge them. */
  const moveBlockingChats = (workspaceIds: readonly string[]) =>
    readStructuredAgentSessionMoveBlockingChats(readHost(), workspaceIds)
  return Object.assign(sleep, { pendingChats, moveBlockingChats })
}

type WorkspaceSleepVerdict =
  | { stopped: true; unproven?: true }
  | { stopped: false; fence: number; moveRefusal?: AgentSessionMovePauseRefusal }
  | null

/** Return only this call’s current proven stops; markAsleep marks exactly those receipts. `member`
 *  keeps the sleep to one tab list's chats (a teammate's own in a shared agent's Home).
 *  `projectMove` also takes a chat whose agent an earlier app run left without proof, and never
 *  stops one that is working. */
export async function sleepStructuredAgentSessionWorkspace(
  host: WorkspaceSleepHost,
  workspaceId: string,
  markAsleep = false,
  admit?: WorkspaceChatStopAdmission,
  member: (sessionId: string) => boolean = () => true,
  projectMove = false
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
  const sessionIds = [...candidates].filter(
    (id) =>
      member(id) &&
      host.deps.store.workspaceChatStatus(id, projectMove ? 'retain' : 'sleep') !== 'absent'
  )
  const moveRefused = new Map<string, AgentSessionMovePauseRefusal>()
  // The last word before the stop, in the chat's lane: a turn can start after the move's own check.
  const admitStop: WorkspaceChatStopAdmission | undefined = projectMove
    ? (sessionId, work) => {
        const block = host.moveBlock(sessionId, work)
        if (block) {
          moveRefused.set(sessionId, block === 'working' ? 'chat_running' : 'chat_unverifiable')
        }
        return !block && (admit?.(sessionId, work) ?? true)
      }
    : admit
  // async converts synchronous close failures to rejections while admitting every close immediately.
  const stops = await Promise.allSettled(
    sessionIds.map(async (sessionId): Promise<WorkspaceSleepVerdict> => {
      // A start holds the chat's lane, so refuse it here instead of waiting it out.
      if (projectMove && host.moveBlock(sessionId, { sessionId, state: 'idle', cursor: null })) {
        moveRefused.set(sessionId, 'chat_running')
        return null
      }
      const stop = await host.lifetime.closeForWorkspaceSleep(
        sessionId,
        workspaceId,
        LOCAL_EXECUTION_HOST_ID,
        admitStop && ((work) => admitStop(sessionId, work))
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
          const pause = projectMove ? await host.judgeMovePause(sessionId) : null
          if (!pause?.paused) {
            return {
              stopped: false,
              fence: record.currentFence,
              ...(pause ? { moveRefusal: pause.refusal } : {})
            }
          }
          const settled = await settleWorkspaceSleepChat(host, sessionId, true, markAsleep)
          if (pause.proven) {
            return settled
          }
          // Unfinished work means something may still hold it, which only proof would settle.
          return settled?.stopped
            ? { ...settled, unproven: true }
            : { stopped: false, fence: record.currentFence, moveRefusal: 'chat_unverifiable' }
        }
        return settleWorkspaceSleepChat(host, sessionId, true, markAsleep)
      })
    })
  )
  const stoppedSessionIds: string[] = []
  const unprovenSessionIds: string[] = []
  const failures: NonNullable<AgentSessionWorkspaceSleepResult['failures']> = []
  for (const [index, stop] of stops.entries()) {
    const sessionId = sessionIds[index]
    const moveRefusal = moveRefused.get(sessionId)
    if (moveRefusal) {
      failures.push({ sessionId, reason: 'stop-unverifiable', moveRefusal })
    } else if (stop.status === 'rejected') {
      host.deps.logger.warn('workspace chat stop receipt could not be decided', {
        scope: 'workspace-chat-receipt',
        sessionId,
        error: stop.reason
      })
      failures.push({ sessionId, reason: 'stop-unverifiable' })
    } else if (stop.value?.stopped) {
      stoppedSessionIds.push(sessionId)
      if (stop.value.unproven) {
        unprovenSessionIds.push(sessionId)
      }
    } else if (
      stop.value &&
      host.deps.store.getConversation(sessionId)?.currentFence === stop.value.fence
    ) {
      const { moveRefusal } = stop.value
      failures.push({
        sessionId,
        reason: 'stop-unverifiable',
        ...(moveRefusal ? { moveRefusal } : {})
      })
    }
  }
  return {
    stoppedSessionIds,
    ...(unprovenSessionIds.length > 0 ? { unprovenSessionIds } : {}),
    ...(failures.length > 0 ? { failures } : {})
  }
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
