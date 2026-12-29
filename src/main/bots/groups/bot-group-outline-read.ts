import type {
  AgentSessionConversationOutline,
  AgentSessionConversationOutlineEntry
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import { outlineReplyProse } from '#shared/agent-session/view/messages/agent-session-outline-text'
import { botGroupPostAnswer } from '#shared/bots/groups/bot-group-post-answer'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { boundJournalConversationOutline } from '../../native-chat/agent-session-journal/outline/journal-outline-budget'
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'

const OUTLINE_BUDGET = 512 * 1024

/** Every post a person typed into one room, with the last answer to it, for a rail to list and jump
 *  to. A post that an automation made is served as its owner's, but nobody typed it. Runs on the
 *  orchestration reader's thread. */
export function readBotGroupOutline(
  { db }: OrchestrationDbConnection,
  { groupId, threadId }: { groupId: string; threadId?: string }
): AgentSessionConversationOutline {
  // One row per turn. An answer that came after later posts stands on a line of its own.
  const rows = db
    .prepare(
      `SELECT post.id, post.sequence, post.record ->> '$.createdAt' AS created,
         post.record ->> '$.text' AS text, json_array_length(post.record, '$.images') AS images,
         turn.value ->> '$.botName' AS bot, coalesce(turn.value ->> '$.reply', (
           SELECT line.record ->> '$.turns[0].reply' FROM bot_group_messages line
           WHERE line.id = 'reply:' || (turn.value ->> '$.operationId'))) AS reply
       FROM bot_group_messages post LEFT JOIN json_each(post.record, '$.turns') turn
       WHERE post.group_id = ? AND coalesce(json_extract(post.record, '$.threadId'), '') = ?
         AND post.record ->> '$.author.kind' = 'owner'
         AND post.record ->> '$.memorySource' IS NULL
         AND post.record ->> '$.automationRun' IS NULL
       ORDER BY post.sequence, turn.key`
    )
    .all(groupId, threadId ?? '')
  const newest = db.prepare('SELECT max(sequence) AS sequence FROM bot_group_messages').get()
  const entries: AgentSessionConversationOutlineEntry[] = []
  for (const { id, sequence, created, text, images, bot, reply } of rows) {
    let entry = entries.at(-1)
    if (entry?.itemId !== id) {
      const imageCount = Number(images)
      entry = {
        itemId: String(id),
        timestamp: Number(created),
        sequence: Number(sequence),
        preview: stripSentImagePromptMarkers(String(text), imageCount).replace(/\s+/g, ' ').trim(),
        imageCount
      }
      entries.push(entry)
    }
    const answer = typeof reply === 'string' ? botGroupPostAnswer(String(bot), reply) : ''
    if (answer) {
      entry.reply = outlineReplyProse(answer)
    }
  }
  return boundJournalConversationOutline(
    {
      sessionId: threadId ?? groupId,
      cursor: { epoch: groupId, sequence: Number(newest?.sequence ?? 0) }
    },
    entries,
    OUTLINE_BUDGET
  )
}
