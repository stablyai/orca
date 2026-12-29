import type {
  AgentSessionConversationOutline,
  AgentSessionConversationOutlineEntry
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import { outlineReplyProse } from '#shared/agent-session/view/messages/agent-session-outline-text'
import { botGroupPostAnswer, MOVED_GROUP_TURN } from '#shared/bots/groups/bot-group-post-answer'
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
  // An answer that came after later posts stands on a line of its own.
  const rows = db
    .prepare(
      `SELECT post.id, post.sequence, post.record ->> '$.createdAt' AS created,
         post.record ->> '$.text' AS text, json_array_length(post.record, '$.images') AS images,
         (SELECT json_group_array(json_array(turn.value ->> '$.botName',
              coalesce(turn.value ->> '$.reply', (
                SELECT line.record ->> '$.turns[0].reply' FROM bot_group_messages line
                WHERE line.id = 'reply:' || replace(turn.value ->> '$.operationId', ?, '')))))
            FROM json_each(post.record, '$.turns') turn) AS local,
         (SELECT json_group_array(json_array(ask.value ->> '$.name',
              coalesce(nullif(ask.value ->> '$.reply.text', ''), (
                SELECT line.record ->> '$.remoteAsks[0].reply.text' FROM bot_group_messages line
                WHERE line.id = 'reply:' || (ask.value ->> '$.requestId')))))
            FROM json_each(post.record, '$.remoteAsks') ask) AS remote
       FROM bot_group_messages post
       WHERE post.group_id = ? AND coalesce(json_extract(post.record, '$.threadId'), '') = ?
         AND post.record ->> '$.author.kind' = 'owner'
         AND post.record ->> '$.memorySource' IS NULL
         AND post.record ->> '$.automationRun' IS NULL
       ORDER BY post.sequence`
    )
    .all(MOVED_GROUP_TURN, groupId, threadId ?? '')
  const newest = db.prepare('SELECT max(sequence) AS sequence FROM bot_group_messages').get()
  const entries = rows.map((row): AgentSessionConversationOutlineEntry => {
    const imageCount = Number(row.images)
    const answers: [string, string | null][] = [
      ...JSON.parse(String(row.local)),
      ...JSON.parse(String(row.remote))
    ]
    const reply = answers.map(([name, text]) => botGroupPostAnswer(name, text)).findLast(Boolean)
    return {
      itemId: String(row.id),
      timestamp: Number(row.created),
      sequence: Number(row.sequence),
      preview: stripSentImagePromptMarkers(String(row.text), imageCount)
        .replace(/\s+/g, ' ')
        .trim(),
      imageCount,
      ...(reply ? { reply: outlineReplyProse(reply) } : {})
    }
  })
  return boundJournalConversationOutline(
    {
      sessionId: threadId ?? groupId,
      cursor: { epoch: groupId, sequence: Number(newest?.sequence ?? 0) }
    },
    entries,
    OUTLINE_BUDGET
  )
}
