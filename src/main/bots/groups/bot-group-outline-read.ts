import type {
  AgentSessionConversationOutline,
  AgentSessionConversationOutlineEntry
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import { outlineReplyProse } from '#shared/agent-session/view/messages/agent-session-outline-text'
import { botGroupLineAnswer } from '#shared/bots/groups/bot-group-post-answer'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { boundJournalConversationOutline } from '../../native-chat/agent-session-journal/outline/journal-outline-budget'
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'

const OUTLINE_BUDGET = 512 * 1024

/** Every post a person typed into one room, with the last answer it led to, for a rail to list and
 *  jump to. A post that an automation made is served as its owner's, but nobody typed it. Runs on the
 *  orchestration reader's thread. */
export function readBotGroupOutline(
  { db }: OrchestrationDbConnection,
  { groupId, threadId }: { groupId: string; threadId?: string }
): AgentSessionConversationOutline {
  // An answer stands under its post, or on a later line that names the post it serves.
  const rows = db
    .prepare(
      `SELECT id, sequence, record ->> '$.createdAt' AS created, record ->> '$.text' AS text,
         json_array_length(record, '$.images') AS images,
         record ->> '$.author.kind' = 'owner' AND record ->> '$.memorySource' IS NULL
           AND record ->> '$.automationRun' IS NULL AS typed,
         coalesce(record ->> '$.serves.id', record ->> '$.rootRequestId', id) AS post,
         (SELECT json_group_array(json_object(
              'botName', turn.value ->> '$.botName', 'reply', turn.value ->> '$.reply'))
            FROM json_each(record, '$.turns') turn) AS turns,
         coalesce(record -> '$.remoteAsks', '[]') AS asks
       FROM bot_group_messages
       WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?
       ORDER BY sequence`
    )
    .all(groupId, threadId ?? '')
  const newest = db.prepare('SELECT max(sequence) AS sequence FROM bot_group_messages').get()
  const answers = new Map<unknown, string>()
  for (const { post, turns, asks } of rows) {
    const answer = botGroupLineAnswer({
      turns: JSON.parse(String(turns)),
      remoteAsks: JSON.parse(String(asks))
    })
    if (answer) {
      answers.set(post, answer)
    }
  }
  const entries = rows
    .filter(({ typed }) => typed)
    .map((row): AgentSessionConversationOutlineEntry => {
      const imageCount = Number(row.images)
      const answer = answers.get(row.id)
      return {
        itemId: String(row.id),
        timestamp: Number(row.created),
        sequence: Number(row.sequence),
        preview: stripSentImagePromptMarkers(String(row.text), imageCount)
          .replace(/\s+/g, ' ')
          .trim(),
        imageCount,
        ...(answer ? { reply: outlineReplyProse(answer) } : {})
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
