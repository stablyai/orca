import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from './bot-group-catalog'
import { readBotGroups } from './bot-group-catalog-snapshot'
import { refreshBotGroups } from './bot-group-list'
import { botGroupRoomLabel } from './bot-group-room-label'
import { runBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'

/** `orca://bot-group/<groupId>`: the group's room, or the linked thread's, on whichever computer lists the group. */
export function openBotGroupLink(groupId: string, threadId: string | undefined): Promise<void> {
  // A newer navigation cancels it as it does a bot link, so a late read can't pull focus back.
  return runBotThreadOpen(JSON.stringify([groupId, 'group', threadId ?? null]), (signal) =>
    openLinkedGroup(groupId, threadId, signal)
  )
}

async function openLinkedGroup(
  groupId: string,
  threadId: string | undefined,
  signal: AbortSignal
): Promise<void> {
  await refreshBotGroups()
  if (signal.aborted) {
    return
  }
  const group = readBotGroups().find((listed) => listed.id === groupId)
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
