// Posts a room holds for later. Each keeps its id when it posts, so a crash between posting and
// removing it never posts it twice.
import type { BotGroupScheduledPost } from '#shared/bots/groups/bot-group-room-marks'
import { errorMessage } from '#shared/errors/error-message'
import { botWorkAllowed } from '../../runtime/construction/bot-work-allowed'
import { GroupPostUnscheduledError, sendBotGroupMessage } from './bot-group-delivery'
import { postAsGroupBot } from './bot-group-room-posts'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupStorageBusy } from './bot-group-write-retry'

/** Timers past this overflow; a sleep or clock change is also caught by looking again. */
const MAX_WAIT_MS = 60_000
const timers = new WeakMap<BotGroupRuntime, NodeJS.Timeout>()
const posting = new WeakSet<BotGroupRuntime>()

/** Waits for the soonest scheduled post; call again whenever the list changes. */
export function armGroupScheduledPosts(groups: BotGroupRuntime): void {
  clearTimeout(timers.get(groups))
  timers.delete(groups)
  if (!groups.ownsDatabase()) {
    return
  }
  let next: BotGroupScheduledPost | undefined
  try {
    ;[next] = groups.db.botGroups.marks.listBotGroupScheduled()
  } catch (error) {
    console.warn('[bot-groups] could not read scheduled messages', error)
    rearmLater(groups)
    return
  }
  if (!next) {
    return
  }
  const wait = Math.min(Math.max(next.dueAt - Date.now(), 0), MAX_WAIT_MS)
  const timer = setTimeout(() => {
    void postDue(groups).catch((error: unknown) => {
      console.warn('[bot-groups] could not post scheduled messages', error)
      rearmLater(groups)
    })
  }, wait)
  timer.unref?.()
  timers.set(groups, timer)
}

/** Looks again after a pause, so a busy database never leaves posts with no timer. */
function rearmLater(groups: BotGroupRuntime): void {
  clearTimeout(timers.get(groups))
  const timer = setTimeout(() => armGroupScheduledPosts(groups), MAX_WAIT_MS)
  timer.unref?.()
  timers.set(groups, timer)
}

async function postDue(groups: BotGroupRuntime): Promise<void> {
  const allowed = botWorkAllowed(groups.runtime, () => armGroupScheduledPosts(groups))
  if (posting.has(groups) || !groups.ownsDatabase() || !allowed()) {
    return
  }
  posting.add(groups)
  let blocked = !groups.runtime.parts.bots.records.enabled()
  try {
    const due = blocked
      ? []
      : groups.db.botGroups.marks.listBotGroupScheduled().filter((post) => post.dueAt <= Date.now())
    for (const post of due) {
      if (!groups.ownsDatabase() || !allowed()) {
        return
      }
      const waits = () => groups.db.botGroups.marks.isBotGroupScheduled(post)
      if (!waits()) {
        continue
      }
      try {
        await postScheduled(groups, post, waits)
        if (waits()) {
          groups.db.botGroups.marks.removeBotGroupScheduled(post.id)
        }
      } catch (error) {
        if (isGroupStorageBusy(error)) {
          blocked = true
          break
        }
        if (error instanceof GroupPostUnscheduledError || !waits()) {
          continue
        }
        groups.db.botGroups.marks.failBotGroupScheduled(post.id, errorMessage(error))
      }
      groups.changed(post.groupId)
    }
  } finally {
    posting.delete(groups)
  }
  if (blocked) {
    // Bots are off or storage is busy: look again later rather than at once.
    rearmLater(groups)
    return
  }
  armGroupScheduledPosts(groups)
}

async function postScheduled(
  groups: BotGroupRuntime,
  post: BotGroupScheduledPost,
  stillScheduled: () => boolean
): Promise<void> {
  const { groupId, threadId, author, text, id } = post
  if (author.id !== null) {
    const request = groups.db.botGroups.marks.readBotGroupScheduledRequest(id)
    if (!request) {
      throw new Error('The request this post belongs to can’t be verified.')
    }
    await postAsGroupBot(
      groups,
      { groupId, threadId },
      { id: author.id, name: author.name },
      id,
      text,
      request,
      stillScheduled
    )
    return
  }
  await sendBotGroupMessage(
    groups,
    {
      groupId,
      threadId,
      text,
      messageId: id,
      revision: groups.store.get(groupId).revision
    },
    { stillScheduled }
  )
}
