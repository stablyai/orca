import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { hasListedLocalBotGroups, readBotGroups } from '../../bot-group-catalog-snapshot'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '../../bot-group-catalog'
import { refreshBotHostGroups, whenLocalBotGroupsListed } from '../../bot-group-list'
import { botGroupRoomOfRow } from '../../bot-group-room-history'
import { botThreadOpenRevision, cancelPendingBotThreadOpen } from './bot-thread-open-lifecycle'
import type { ChatOpenUnavailable } from './chat-open-failure-toast'

type GroupMemberOpenOptions = {
  hostId: () => ExecutionHostId
  retry: () => Promise<unknown>
  unavailable: (agent?: string, context?: ChatOpenUnavailable) => void
  signal?: AbortSignal
}

/** Wraps async retry handlers so toast callbacks never emit unhandled promise rejections. */
function wrapRetry(retry: () => Promise<unknown>): () => Promise<void> {
  return async () => {
    try {
      await retry()
    } catch {
      /* Retry failures are ignored when invoked from a fire-and-forget toast callback. */
    }
  }
}

async function loadBotHostGroups(hostId: ExecutionHostId): Promise<boolean> {
  try {
    if (hostId === LOCAL_EXECUTION_HOST_ID && !hasListedLocalBotGroups()) {
      return await whenLocalBotGroupsListed()
    }
    await refreshBotHostGroups(hostId)
    return true
  } catch {
    return false
  }
}

/** A group member's session opens only as its group room, never as a standalone chat. */
export async function openBotGroupMemberSession(
  session: {
    structuredSession: NonNullable<AiVaultSession['structuredSession']>
    agent?: string
  },
  options: GroupMemberOpenOptions
): Promise<boolean> {
  if (options.signal?.aborted) {
    return false
  }
  const openRevision = options.signal ? null : botThreadOpenRevision()
  if (openRevision !== null) {
    cancelPendingBotThreadOpen()
  }
  let room = botGroupRoomOfRow(readBotGroups(), session)
  if (!room) {
    const listed = await loadBotHostGroups(options.hostId())
    if (options.signal?.aborted) {
      return false
    }
    if (openRevision !== null && botThreadOpenRevision() !== openRevision) {
      return false
    }
    room = botGroupRoomOfRow(readBotGroups(), session)
    if (!room) {
      options.unavailable(session.agent ?? '', {
        detail: listed ? 'Group room not found.' : 'Group list not loaded.',
        retry: wrapRetry(options.retry)
      })
      return false
    }
  }
  try {
    await (options.signal
      ? openBotGroupRoom(room.group, room.roomId, room.label, { signal: options.signal })
      : openBotGroupRoom(room.group, room.roomId, room.label))
  } catch (error: unknown) {
    if (error instanceof BotGroupRoomUnavailableError) {
      if (!error.userNotified && !options.signal?.aborted) {
        toast.error(error.message)
      }
      return false
    }
    throw error
  }
  return !options.signal?.aborted
}
