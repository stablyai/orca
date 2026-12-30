import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { isBotGroupMemberSession, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupNews } from '#shared/bots/groups/bot-group-news'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { activityMarkRegistryForStore } from '../../runtime/client/activity-marks/activity-mark-registry'
import type { BotGroupStore } from './bot-group-store'
import { loadedBotGroups } from './bot-group-runtime-registry'

type ReadTimes = Readonly<Record<string, number>>
const roomIds = (group: BotGroup) => [group.id, ...(group.threads ?? []).map(({ id }) => id)]

const groupNews = (store: BotGroupStore, group: BotGroup) =>
  new Map(
    roomIds(group).flatMap((id) => [
      ...botGroupNews(id, store.roomMessages(group.id, id === group.id ? undefined : id))
    ])
  )

function hasUnread(store: BotGroupStore, group: BotGroup, read: ReadTimes): boolean {
  const news = groupNews(store, group)
  return (
    // A mark never passes this host's clock, which may have been set back since the reply.
    [...news].some(([key, at]) => Math.min(at, Date.now()) > (read[key] ?? 0)) ||
    // A reply still being saved is in no room yet, so nobody has read it.
    store
      .pendingReplyIntents(0, group.id)
      .some(({ sessionId, endedAt }) => (news.get(chatPaneKey(sessionId)) ?? 0) < endedAt)
  )
}

/** Marks group chats read up to `upTo`; false when these are not all a group's. A room's own key
 *  ends a read, and clears the group's dot if none of its chats has unread news. */
export async function readBotGroupChats(
  runtime: OrcaRuntimeService,
  paneKeys: readonly string[],
  upTo: number
): Promise<boolean> {
  const ids = paneKeys.map(chatPaneKeySessionId)
  const store = loadedBotGroups(runtime)?.store
  const group = store?.list().find((one) => roomIds(one).some((id) => ids.includes(id)))
  const host = runtime.parts.host.requireStore()
  const marks = activityMarkRegistryForStore(host)
  if (!store || !marks || !(group || ids.every(isBotGroupMemberSession))) {
    return false
  }
  marks.apply({ acknowledgedAgentsByPaneKey: Object.fromEntries(paneKeys.map((k) => [k, upTo])) })
  if (
    group &&
    host.getFolderWorkspace(group.folderWorkspaceId)?.isUnread &&
    !hasUnread(store, group, marks.marks().acknowledgedAgentsByPaneKey)
  ) {
    await runtime.updateFolderWorkspace(group.folderWorkspaceId, { isUnread: false })
  }
  return true
}

/** A group without a dot has nothing unread, however it lost it: news at `at` starts afresh. */
export function forgetBotGroupNewsBefore(runtime: OrcaRuntimeService, home: string, at: number) {
  const store = loadedBotGroups(runtime)?.store
  const group = store?.list().find((one) => one.folderWorkspaceId === home)
  const host = runtime.parts.host.requireStore()
  if (store && group && !host.getFolderWorkspace(home)?.isUnread) {
    const old = [...groupNews(store, group)].filter(([, newsAt]) => newsAt > 0 && newsAt < at)
    activityMarkRegistryForStore(host)?.apply({
      acknowledgedAgentsByPaneKey: Object.fromEntries(old)
    })
  }
}
