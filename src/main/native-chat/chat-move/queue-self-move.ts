import { timingSafeEqual } from 'node:crypto'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { chatMoveGrant } from '../../runtime/agent-session/environment/chat-move-grant'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { publishChatTabInBackground } from '../../runtime/session-tabs/chat/background-chat-tab-publication'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { queueChatMove, cancelChatMove } from '../agent-session-wire/host/pending-chat-move'

type Host = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type Request = { sessionId: string; grant: string; worktree: string }

function ownsChatMove(record: AgentSessionRecord, grant: string): boolean {
  const { lease, sessionId } = record
  const token = lease.ownerProcess?.spawnToken
  if (!token || lease.claimStatus !== 'live' || lease.unreconciled || lease.handoffStage) {
    return false
  }
  const expected = Buffer.from(chatMoveGrant(sessionId, token))
  const actual = Buffer.from(grant)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function eligible(runtime: OrcaRuntimeService, host: Host, record: AgentSessionRecord): boolean {
  const id = record.sessionId
  return (
    (record.provider === 'codex' || record.provider === 'claude') &&
    !isBotGroupMemberSession(id) &&
    !botOfSession(runtime.bots, id) &&
    !host.deps.hasOpenDispatch?.(record) &&
    runtime.chatTabPersonOf(id) === 'owner' &&
    !runtime.chatTabPeople(id).some((person) => person !== 'owner')
  )
}

export async function queueSelfMove(runtime: OrcaRuntimeService, request: Request) {
  const host = getStructuredAgentSessionHost()
  const { sessionId, grant, worktree } = request
  const record = host?.deps.store.getRecord(sessionId)
  if (
    !host ||
    !record ||
    !ownsChatMove(record, grant) ||
    !host.agentRunning(sessionId) ||
    !host.isSessionTabVisible(sessionId) ||
    host.deps.store.readOnly ||
    !eligible(runtime, host, record)
  ) {
    throw new InvalidArgumentError(
      'This requires your own running Codex or Claude chat in an open tab.'
    )
  }
  const target = await runtime.resolveStructuredAgentSessionLocation(worktree)
  if (
    host.deps.isBotHome?.(target.workspaceId) ||
    isFloatingWorkspaceId(target.workspaceId) ||
    target.executionHostId !== record.location.executionHostId ||
    target.wslDistro !== record.location.wslDistro
  ) {
    throw new InvalidArgumentError('Choose a project on the same host and WSL distribution.')
  }
  if (target.workspaceId === record.location.workspaceId) {
    cancelChatMove(host.deps.store, sessionId)
    return { outcome: 'unchanged', workspaceId: target.workspaceId }
  }
  const authority = await runtime.prepareStructuredAgentSessionRevealWorkspace(target)
  try {
    authority.check()
    const work = await host.currentWork(sessionId)
    if (!work?.working()) {
      throw new InvalidArgumentError('Request a move during the current reply.')
    }
    const current = host.deps.store.getRecord(sessionId)
    if (!current || !ownsChatMove(current, grant) || getStructuredAgentSessionHost() !== host) {
      throw new InvalidArgumentError('The chat changed while resolving the destination.')
    }
    authority.check()
    const at = host.deps.now?.() ?? Date.now()
    queueChatMove(host.deps.store, sessionId, {
      run: () => moveAtRest(runtime, host, record, target, at),
      failed: () =>
        host.deps.logger.warn('Could not move chat after the turn', {
          scope: 'chat-move',
          sessionId
        })
    })
    return { outcome: 'queued', workspaceId: target.workspaceId }
  } finally {
    authority.release()
  }
}

async function moveAtRest(
  runtime: OrcaRuntimeService,
  host: Host,
  source: AgentSessionRecord,
  target: AgentSessionExecutionLocation,
  at: number
) {
  const { sessionId, location } = source
  const { store } = host.deps
  const current = () => {
    const record = store.getRecord(sessionId)
    return (
      getStructuredAgentSessionHost() === host &&
      !!record &&
      record.lease.runtimeFence === source.lease.runtimeFence &&
      record.lease.claimStatus === 'live' &&
      !host.deps.isBotHome?.(target.workspaceId) &&
      record.provider === source.provider &&
      agentSessionExecutionLocationsEqual(record.location, location) &&
      host.isSessionTabVisible(sessionId) &&
      eligible(runtime, host, record)
    )
  }
  if (!current()) {
    return
  }
  const authority = await runtime.prepareStructuredAgentSessionRevealWorkspace(target)
  try {
    authority.check()
    if (!current()) {
      return
    }
    const closed = await closeStructuredAgentSessionChild(sessionId, {
      runtime,
      evictedBy: 'chat-move',
      closesHeldTab: true,
      skipBotHandover: true,
      keepPersonInputAfter: at,
      admitClose: (work) =>
        work.sessionId === sessionId && work.state === 'idle' && authority.current() && current()
    })
    if (!closed.stopped) {
      return
    }
    try {
      await host.serialize(sessionId, async () => {
        authority.check()
        const record = store.getRecord(sessionId)
        if (
          host.hasSession(sessionId) ||
          !record ||
          !agentSessionLeaseIsReleased(record.lease) ||
          !agentSessionExecutionLocationsEqual(record.location, location) ||
          host.deps.isBotHome?.(target.workspaceId) ||
          record.provider !== source.provider ||
          !eligible(runtime, host, record) ||
          host !== getStructuredAgentSessionHost()
        ) {
          return
        }
        const ids = await store.rekeyWorkspaceLocations([
          {
            fromWorkspaceId: location.workspaceId,
            toWorkspaceId: target.workspaceId,
            toWorkspaceKind: target.workspaceKind,
            executionHostId: target.executionHostId,
            selfMove: { sessionId, fence: record.lease.runtimeFence, at: Date.now() }
          }
        ])
        if (!ids.includes(sessionId)) {
          throw new Error('The chat was reopened during the move.')
        }
      })
    } finally {
      if (getStructuredAgentSessionHost() === host && store.getRecord(sessionId)) {
        await publishChatTabInBackground(runtime, host, sessionId)
      }
    }
  } finally {
    authority.release()
  }
}
