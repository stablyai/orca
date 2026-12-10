import { toast } from 'sonner'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { translate } from '@/i18n/i18n'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from './bot-group-catalog'
import { readBotGroupsOnHost } from './bot-group-catalog-snapshot'
import { readBotGroupsForOpen } from './bot-group-list'
import { botGroupRoomLabel } from './bot-group-room-label'
import { forEachBotHost } from './bot-hosts'
import { runBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from './agent-session/open/bot-thread-open-navigation'

/** `orca://bot-group/<groupId>`: the group's room, or the linked thread's, on whichever computer lists the group. */
export function openBotGroupLink(groupId: string, threadId: string | undefined): Promise<void> {
  // A newer navigation cancels it as it does a bot thread link, and so does the user picking
  // another workspace while it reads, so a late read can't pull focus back. The room's own
  // activation trips the same observer, after openBotGroupRoom's last cancellation point.
  return runBotThreadOpen(JSON.stringify([groupId, 'group', threadId ?? null]), (signal) =>
    withBotThreadOpenNavigation(signal, () => openLinkedGroup(groupId, threadId, signal))
  )
}

async function openLinkedGroup(
  groupId: string,
  threadId: string | undefined,
  signal: AbortSignal
): Promise<void> {
  const group = await findLinkedGroup(groupId, signal)
  if (signal.aborted) {
    return
  }
  if (!group) {
    toast.info(translate('bots.deepLink.groupMissing', "That group isn't on this computer."))
    return
  }
  // A deleted thread still opens its group.
  const roomId = group.threads?.some((thread) => thread.id === threadId) ? threadId : undefined
  try {
    await openBotGroupRoom(
      group,
      roomId ?? group.id,
      botGroupRoomLabel(group, roomId),
      undefined,
      signal
    )
  } catch (error: unknown) {
    if (!(error instanceof BotGroupRoomUnavailableError && error.userNotified)) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
}

async function findLinkedGroup(
  groupId: string,
  signal: AbortSignal
): Promise<BotGroup | undefined> {
  // Each host's current listing, not the cache after a refresh: a read superseded mid-flight
  // publishes nothing, so an empty cache would report a group that exists as missing.
  const listings = await forEachBotHost(
    async ({ hostId }) =>
      (await readBotGroupsForOpen(hostId, signal)) ?? readBotGroupsOnHost(hostId)
  )
  for (const { value } of listings) {
    const group = value?.find((listed) => listed.id === groupId)
    if (group) {
      return group
    }
  }
  return undefined
}
