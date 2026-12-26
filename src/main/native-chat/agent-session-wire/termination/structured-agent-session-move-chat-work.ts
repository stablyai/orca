/** Which chats a project move must wait for: only an agent running or starting here can be cut. */
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { agentSessionRecordShownName } from '../../../runtime/agent-session/records/agent-session-record-shown-name'
import { openUsageLimitChats } from '../recovery/structured-agent-session-usage-limit-disposition'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'
import type {
  StructuredAgentSessionConversationLifetime,
  StructuredAgentSessionHostDeps
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionCloseWork } from './structured-agent-session-close-work'

const READ_TIMEOUT_MS = 5_000

export type StructuredAgentSessionMoveBlockingChat = {
  sessionId: string
  workspaceId: string
  title: string | null
  state: 'working' | 'unverifiable'
}

export type StructuredAgentSessionMoveChatHost = {
  deps: Pick<StructuredAgentSessionHostDeps, 'store'>
  tasks: Pick<StructuredAgentSessionTaskQueue, 'pendingMembers'>
  lifetime: Pick<StructuredAgentSessionConversationLifetime, 'closeForWorkspaceSleep'>
  sessions: StructuredAgentSessionConversations
  runtimeState: Pick<
    StructuredAgentSessionHostRuntimeState,
    'hasDeliveryWork' | 'acquireAborts' | 'startFlights'
  >
}

function startUnderWay({ runtimeState }: StructuredAgentSessionMoveChatHost, id: string): boolean {
  return runtimeState.hasDeliveryWork(id) || runtimeState.acquireAborts.has(id)
}

/** Null lets the pause go on: with no agent here, its own proof of what is gone decides. */
export function structuredAgentSessionMoveBlock(
  host: StructuredAgentSessionMoveChatHost,
  sessionId: string,
  work: StructuredAgentSessionCloseWork['state']
): StructuredAgentSessionMoveBlockingChat['state'] | null {
  if (startUnderWay(host, sessionId)) {
    return 'working'
  }
  const session = host.sessions.get(sessionId)
  const child = session?.child
  if (
    work === 'idle' ||
    !child ||
    child.close ||
    (session.lastEndedChild && sameProviderChild(child, session.lastEndedChild))
  ) {
    return null
  }
  return work === 'busy' ? 'working' : 'unverifiable'
}

/** Asks what the pause's stop would be told, and refuses it, so nothing stops. */
async function readWork(
  { lifetime }: StructuredAgentSessionMoveChatHost,
  sessionId: string,
  workspaceId: string
): Promise<StructuredAgentSessionCloseWork['state']> {
  let state: StructuredAgentSessionCloseWork['state'] = 'unknown'
  await lifetime
    .closeForWorkspaceSleep(sessionId, workspaceId, LOCAL_EXECUTION_HOST_ID, (work) => {
      state = work.state
      return false
    })
    .catch(() => undefined)
  return state
}

/** Reads only, with the judgement the pause repeats in each chat's lane. */
export async function readStructuredAgentSessionMoveBlockingChats(
  host: StructuredAgentSessionMoveChatHost,
  workspaceIds: readonly string[]
): Promise<StructuredAgentSessionMoveBlockingChat[]> {
  const { store } = host.deps
  const scope = new Set(workspaceIds)
  const pending = new Map(
    [...scope].flatMap((workspaceId) =>
      host.tasks
        .pendingMembers(workspaceId, LOCAL_EXECUTION_HOST_ID)
        .map((sessionId) => [sessionId, workspaceId] as const)
    )
  )
  const sessionIds = new Set([
    ...pending.keys(),
    ...host.sessions.keys(),
    ...host.runtimeState.startFlights.startingSessionIds(),
    ...host.runtimeState.acquireAborts.activeSessionIds()
  ])
  const chats = await Promise.all(
    [...sessionIds].map(async (sessionId): Promise<StructuredAgentSessionMoveBlockingChat[]> => {
      const record = store.getConversation(sessionId)
      const location = record?.location
      const workspaceId =
        location?.executionHostId === LOCAL_EXECUTION_HOST_ID
          ? location.workspaceId
          : pending.get(sessionId)
      if (workspaceId === undefined || !scope.has(workspaceId)) {
        return []
      }
      // A start holds the chat's lane, so its work is not read there.
      const state =
        pending.has(sessionId) || startUnderWay(host, sessionId)
          ? 'working'
          : host.sessions.get(sessionId)?.child
            ? structuredAgentSessionMoveBlock(
                host,
                sessionId,
                await withTimeout(
                  readWork(host, sessionId, workspaceId),
                  READ_TIMEOUT_MS,
                  'unknown'
                )
              )
            : null
      return state
        ? [
            {
              sessionId,
              workspaceId,
              title: record ? agentSessionRecordShownName(store, record) : null,
              state
            }
          ]
        : []
    })
  )
  return chats.flat()
}

/** Open chats at their usage limit that Orca continues by itself, which a pause would cancel. */
export async function readStructuredAgentSessionScheduledContinues(
  host: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store'>
    usageLimitContinue: {
      readCleanupUsageLimitWait: (id: string) => Promise<'waiting' | 'none' | 'unavailable'>
    }
  },
  workspaceIds: readonly string[]
): Promise<StructuredAgentSessionMoveBlockingChat[]> {
  const { store } = host.deps
  const chats = await Promise.all(
    openUsageLimitChats(store).map(
      async (sessionId): Promise<StructuredAgentSessionMoveBlockingChat[]> => {
        const record = store.getConversation(sessionId)
        const { executionHostId, workspaceId } = record?.location ?? {}
        if (
          !record ||
          !workspaceId ||
          executionHostId !== LOCAL_EXECUTION_HOST_ID ||
          !workspaceIds.includes(workspaceId)
        ) {
          return []
        }
        const wait = await withTimeout(
          host.usageLimitContinue.readCleanupUsageLimitWait(sessionId).catch(() => 'unavailable'),
          READ_TIMEOUT_MS,
          'unavailable'
        )
        const title = agentSessionRecordShownName(store, record)
        const state = wait === 'waiting' ? 'working' : 'unverifiable'
        return wait === 'none' ? [] : [{ sessionId, workspaceId, title, state }]
      }
    )
  )
  return chats.flat()
}
