import { toast } from 'sonner'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { translate } from '@/i18n/i18n'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from './bot-group-catalog'
import { readBotGroups } from './bot-group-catalog-snapshot'
import { readBotGroupsForOpen } from './bot-group-list'
import { botGroupRoomLabel } from './bot-group-room-label'
import { forEachBotHost } from './bot-hosts'
import { runBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from './agent-session/open/bot-thread-open-navigation'

/** `orca://bot-group/<groupId>`: the group's room, or the linked thread's, on whichever computer lists the group. */
export function openBotGroupLink(groupId: string, threadId: string | undefined): Promise<void> {
  // A newer navigation cancels it as it does a bot thread link, and so does the user picking
  // another workspace while it reads, so a late read can't pull focus back.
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
      // Not the signal itself: activating the home trips the observer too, and the room must
      // still show once main's frame draws its tab.
      () => !signal.aborted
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
  // Waits for each connected host's current listing: a read superseded mid-flight publishes
  // nothing, so looking right after a refresh would report a group that exists as missing.
  await forEachBotHost(({ hostId }) => readBotGroupsForOpen(hostId, signal))
  // Every listed host's groups, a disconnected server's last listing included.
  return readBotGroups().find((listed) => listed.id === groupId)
}
