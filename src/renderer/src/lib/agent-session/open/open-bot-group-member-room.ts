import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  StructuredSessionOpenDeps,
  StructuredSessionOpenResult
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { readBotGroupsForOpen } from '../../bot-group-list'
import { readBotGroupsOnHost } from '../../bot-group-catalog-snapshot'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '../../bot-group-catalog'
import { botGroupRoomOfRow } from '../../bot-group-room-history'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'

export type LocatedBotGroupMember = {
  sessionId: string
  workspaceId: string
  owner: RuntimeClientTarget
}

/** Records a group-member target before raw tab lookup or reveal; returns true when captured. */
export function captureBotGroupMemberTarget(
  target: { sessionId: string; worktreeId: string },
  owner: RuntimeClientTarget,
  onGroupMember?: (member: LocatedBotGroupMember) => void
): boolean {
  if (!onGroupMember || !isBotGroupMemberSession(target.sessionId)) {
    return false
  }
  onGroupMember({ sessionId: target.sessionId, workspaceId: target.worktreeId, owner })
  return true
}

/** Wraps a locator so any resolved group-member chat is captured before raw reveal. */
export function wrapLocateForBotGroupMember(
  locate: StructuredSessionOpenDeps['locate'],
  owner: RuntimeClientTarget,
  onGroupMember?: (member: LocatedBotGroupMember) => void
): StructuredSessionOpenDeps['locate'] {
  if (!onGroupMember) {
    return locate
  }
  return async (address, messageIds) => {
    const found = await locate(address, messageIds)
    if (
      'location' in found &&
      found.location?.kind === 'chat' &&
      captureBotGroupMemberTarget(found.location, owner, onGroupMember)
    ) {
      return { reason: 'unknown', beforeEffects: true }
    }
    return found
  }
}

/** Routes a sender lookup that resolved to a group-member session through room opening. */
export async function openLocatedBotGroupMemberRoom(
  member: LocatedBotGroupMember,
  agent: string | undefined,
  options: {
    current: () => boolean
    retry: () => Promise<unknown>
    feedback: StructuredSessionOpenFeedback
    signal?: AbortSignal
  }
): Promise<StructuredSessionOpenResult> {
  const hostId = getRuntimeTargetHostId(member.owner)
  const session = {
    structuredSession: { sessionId: member.sessionId, workspaceId: member.workspaceId },
    agent
  }
  let openedRoom: { worktreeId: string; roomId: string } | undefined
  const outcome = await openBotGroupMemberRoom(session, hostId, {
    ...options,
    onOpenedRoom: (room) => {
      openedRoom = room
    }
  })
  if (outcome === 'opened') {
    const worktreeId = openedRoom?.worktreeId ?? member.workspaceId
    const roomId = openedRoom?.roomId ?? member.sessionId
    const tab = useAppStore
      .getState()
      .unifiedTabsByWorktree[worktreeId]?.find(
        (candidate) => candidate.contentType === 'room' && candidate.entityId === roomId
      )
    return {
      kind: 'opened',
      target: { sessionId: roomId, worktreeId, agent },
      tab: { id: tab?.id ?? roomId, sessionId: roomId, agent }
    }
  }
  return outcome === 'superseded'
    ? { kind: 'superseded' }
    : { kind: 'failed', failure: { reason: 'unknown', beforeEffects: true } }
}

type BotGroupMemberRoomOpenOutcome = 'opened' | 'unavailable' | 'superseded'

const roomOpensInFlight = new Map<
  string,
  { current: () => boolean; result: Promise<BotGroupMemberRoomOpenOutcome> }
>()

/** Open a group member's session only as its room, refreshing the host's catalog on a miss. */
export function openBotGroupMemberRoom(
  session: Pick<AiVaultSession, 'structuredSession'> & { agent?: string },
  host: ExecutionHostId,
  options: {
    current: () => boolean
    retry: () => Promise<unknown>
    feedback: StructuredSessionOpenFeedback
    signal?: AbortSignal
    onOpenedRoom?: (room: { worktreeId: string; roomId: string }) => void
    /** The host's list has no room with this member. */
    onGone?: () => void
  }
): Promise<BotGroupMemberRoomOpenOutcome> {
  const { current, signal } = options
  const isCurrent = (): boolean => !signal?.aborted && current()
  if (!isCurrent()) {
    return Promise.resolve('superseded')
  }
  const sessionId = session.structuredSession?.sessionId
  const key =
    !signal && !options.onOpenedRoom && !options.onGone && sessionId
      ? `${host}\0${sessionId}`
      : undefined
  const pending = key === undefined ? undefined : roomOpensInFlight.get(key)
  if (pending?.current()) {
    return pending.result
  }
  const result = executeBotGroupMemberRoomOpen(session, host, options, isCurrent).finally(() => {
    if (key !== undefined && roomOpensInFlight.get(key)?.result === result) {
      roomOpensInFlight.delete(key)
    }
  })
  if (key !== undefined) {
    roomOpensInFlight.set(key, { current: isCurrent, result })
  }
  return result
}

async function executeBotGroupMemberRoomOpen(
  session: Pick<AiVaultSession, 'structuredSession'> & { agent?: string },
  host: ExecutionHostId,
  options: {
    retry: () => Promise<unknown>
    feedback: StructuredSessionOpenFeedback
    signal?: AbortSignal
    onOpenedRoom?: (room: { worktreeId: string; roomId: string }) => void
    /** The host's list has no room with this member. */
    onGone?: () => void
  },
  isCurrent: () => boolean
): Promise<BotGroupMemberRoomOpenOutcome> {
  const { feedback, onOpenedRoom, retry, signal } = options
  const cached = readBotGroupsOnHost(host)
  let groups = cached
  let room = cached && botGroupRoomOfRow(cached, session)
  let refreshed = false
  if (!room) {
    refreshed = true
    groups = await readBotGroupsForOpen(host, signal)
    if (!isCurrent()) {
      return 'superseded'
    }
    if (groups && groups !== cached) {
      room = botGroupRoomOfRow(groups, session)
    }
  }
  const onRetry = (): void => void retry().catch(() => {})
  if (room) {
    const attempt = await openResolvedRoom(
      room,
      session,
      feedback,
      onRetry,
      isCurrent,
      signal,
      !refreshed
    )
    if (attempt.kind !== 'revalidate') {
      if (attempt.kind === 'opened') {
        onOpenedRoom?.({
          worktreeId: folderWorkspaceKey(room.group.folderWorkspaceId),
          roomId: room.roomId
        })
      }
      return attempt.kind
    }
    groups = await readBotGroupsForOpen(host, signal)
    if (!isCurrent()) {
      return 'superseded'
    }
    const updated = groups ? botGroupRoomOfRow(groups, session) : null
    if (updated) {
      if (updated.group.folderWorkspaceId === room.group.folderWorkspaceId) {
        feedback.unavailable(session.agent, { message: attempt.message, retry: onRetry })
        return 'unavailable'
      }
      const retryAttempt = await openResolvedRoom(
        updated,
        session,
        feedback,
        onRetry,
        isCurrent,
        signal,
        false
      )
      if (retryAttempt.kind === 'opened') {
        onOpenedRoom?.({
          worktreeId: folderWorkspaceKey(updated.group.folderWorkspaceId),
          roomId: updated.roomId
        })
      }
      return retryAttempt.kind === 'revalidate' ? 'unavailable' : retryAttempt.kind
    }
  }
  if (groups) {
    options.onGone?.()
  }
  feedback.unavailable(session.agent, {
    detail: groups ? 'Group room not found.' : 'Group list not loaded.',
    retry: onRetry
  })
  return 'unavailable'
}

async function openResolvedRoom(
  room: NonNullable<ReturnType<typeof botGroupRoomOfRow>>,
  session: Pick<AiVaultSession, 'structuredSession'> & { agent?: string },
  feedback: StructuredSessionOpenFeedback,
  onRetry: () => void,
  isCurrent: () => boolean,
  signal: AbortSignal | undefined,
  canRevalidate: boolean
): Promise<{ kind: BotGroupMemberRoomOpenOutcome } | { kind: 'revalidate'; message: string }> {
  try {
    return {
      kind: (await openBotGroupRoom(room.group, room.roomId, room.label, isCurrent, signal))
        ? 'opened'
        : 'superseded'
    }
  } catch (error: unknown) {
    if (!isCurrent()) {
      return { kind: 'superseded' }
    }
    if (error instanceof BotGroupRoomUnavailableError) {
      if (canRevalidate && !error.userNotified) {
        return { kind: 'revalidate', message: error.message }
      }
      if (!error.userNotified) {
        feedback.unavailable(session.agent, { message: error.message, retry: onRetry })
      }
      return { kind: 'unavailable' }
    }
    feedback.unavailable(session.agent, {
      detail: errorMessage(error),
      retry: onRetry
    })
    return { kind: 'unavailable' }
  }
}
