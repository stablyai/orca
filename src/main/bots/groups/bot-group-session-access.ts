import { botGroupSessionIds, isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import type { BotGroupRuntime } from './bot-group-runtime'
import { loadedBotGroups } from './bot-group-runtime-registry'

const roomOwnerCaches = new WeakMap<
  BotGroupRuntime,
  {
    refs: ReturnType<BotGroupRuntime['ownershipGroupRefs']>
    owners: ReadonlyMap<string, string>
  }
>()

function roomOwnerFolderId(groups: BotGroupRuntime, sessionId: string): string | null {
  const refs = groups.ownershipGroupRefs()
  let cached = roomOwnerCaches.get(groups)
  if (cached?.refs !== refs) {
    const owners = new Map<string, string>()
    for (const group of groups.store.list()) {
      for (const id of botGroupSessionIds([group, ...(group.threads ?? [])])) {
        if (!owners.has(id)) {
          owners.set(id, group.folderWorkspaceId)
        }
      }
    }
    cached = { refs, owners }
    roomOwnerCaches.set(groups, cached)
  }
  return cached.owners.get(sessionId) ?? null
}

/** True for every non-group session, and for a group member session while it is still a member. */
export function botGroupSessionMembershipCurrent(
  runtime: OrcaRuntimeService,
  sessionId: string
): boolean {
  return !isBotGroupMemberSession(sessionId) || loadedBotGroups(runtime, sessionId) !== null
}

/** Group-home workspace key owning a current or former group-room member chat in Session History, or null. */
export function botGroupRoomOwnerWorkspaceId(
  runtime: OrcaRuntimeService,
  sessionId: string,
  hasFolderWorkspace?: (folderWorkspaceId: string) => boolean
): string | null {
  if (!isBotGroupMemberSession(sessionId) || !runtime.parts.bots.records.enabled()) {
    return null
  }
  const groups = loadedBotGroups(runtime)
  const folderId = groups ? roomOwnerFolderId(groups, sessionId) : null
  if (!folderId || (hasFolderWorkspace && !hasFolderWorkspace(folderId))) {
    return null
  }
  return folderWorkspaceKey(folderId)
}

/** Any caller, a person or an agent, may operate a group member session while it is still a member. */
export function assertBotGroupSessionAccess(runtime: OrcaRuntimeService, sessionId: string): void {
  if (!botGroupSessionMembershipCurrent(runtime, sessionId)) {
    throw new Error('This bot is no longer a member of the group.')
  }
}

export const BOT_GROUP_ROOM_CARD_REFUSAL =
  "This card can't show in a group room, so none was shown. Ask your owner to request this in your Home chat."

/** A room draws only its members' turns, so a card written into a member's session would never show. */
export function refuseBotGroupRoomCard(sessionId: string): void {
  if (isBotGroupMemberSession(sessionId)) {
    throw new InvalidArgumentError(BOT_GROUP_ROOM_CARD_REFUSAL)
  }
}
