import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  parseBotGroupPostLink,
  type BotGroupPostLink
} from '#shared/bots/groups/bot-group-post-link'
import { errorMessage } from '#shared/errors/error-message'
import { readBotGroups } from './bot-group-catalog-snapshot'
import { refreshBotHostGroups } from './bot-group-list'
import { listBotHosts, type BotOnHost } from './bot-hosts'

/** The post a room should scroll to once it is loaded; the room clears it. */
export type BotGroupPostTarget = { roomId: string; postId: string }

export const useBotGroupPostTarget = create<{ target: BotGroupPostTarget | null }>()(() => ({
  target: null
}))

export function botGroupPostTargetIn(roomId: string): BotGroupPostTarget | null {
  const { target } = useBotGroupPostTarget.getState()
  return target?.roomId === roomId ? target : null
}

/** Another window raised this room's tab here for one of its posts. */
export function targetPostInRoomTab(tabId: string, postId: string): void {
  const roomId = useAppStore.getState().getTab(tabId)?.entityId
  if (roomId) {
    useBotGroupPostTarget.setState({ target: { roomId, postId } })
  }
}

export function consumeBotGroupPostTarget(target: BotGroupPostTarget): void {
  if (useBotGroupPostTarget.getState().target === target) {
    useBotGroupPostTarget.setState({ target: null })
  }
}

/** Opens a room that then scrolls to `target`; an open that never happened leaves no post behind for a
 *  later visit to scroll to. */
export async function openOnBotGroupPost<T>(
  target: BotGroupPostTarget | null,
  open: () => Promise<T>
): Promise<T> {
  if (target) {
    useBotGroupPostTarget.setState({ target })
  }
  let opened: T | null = null
  try {
    opened = await open()
    return opened
  } finally {
    if (target && !opened) {
      consumeBotGroupPostTarget(target)
    }
  }
}

/** Opens the room a link names, on `host` when given, and scrolls to its post. */
export async function openBotGroupPost(link: BotGroupPostLink, host?: BotOnHost): Promise<void> {
  const { threadId, postId } = link
  // A saved list can hold the group without a thread made since, so the thread is looked for too.
  const find = () =>
    readBotGroups().find(
      (group) =>
        group.id === link.groupId &&
        (!host || group.hostId === host.hostId) &&
        (!threadId || group.threads?.some((thread) => thread.id === threadId))
    )
  if (!find()) {
    await Promise.allSettled(listBotHosts().map(({ hostId }) => refreshBotHostGroups(hostId)))
  }
  const group = find()
  if (!group) {
    toast.info(translate('bots.groups.post.roomGone', 'That group chat isn’t on this computer.'))
    return
  }
  const roomId = threadId ?? group.id
  // Loaded on use: the link renderer reads this module at startup, before any room opens.
  const { openBotGroup } = await import('./bot-group-catalog')
  await openOnBotGroupPost(postId ? { roomId, postId } : null, () => openBotGroup(group, roomId))
}

/** Opens a room post link; false for any other address. */
export function openBotGroupPostHref(href: string | undefined): boolean {
  const link = href ? parseBotGroupPostLink(href) : null
  if (!link) {
    return false
  }
  void openBotGroupPost(link).catch((error: unknown) => toast.error(errorMessage(error)))
  return true
}
