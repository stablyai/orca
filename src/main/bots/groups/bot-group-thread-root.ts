// The main-room post a thread was opened from: what names the thread, and what its members read first.
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupThread
} from '../../../shared/bots/groups/bot-group'
import { cutBotGroupThreadTitle } from '../../../shared/bots/groups/bot-group-schema'
import { stripQuietBotMarker } from '../../../shared/bot-quiet-result'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { botGroupMessageSummary } from './bot-group-attachments'
import type { BotGroupRuntime } from './bot-group-runtime'

/** The post as a message of its own that asks no one; null once it is gone. */
export function groupThreadRoot(
  groups: BotGroupRuntime,
  groupId: string,
  postId: string
): BotGroupMessage | null {
  const post = groups.store.message(postId)
  const message = post ?? groups.store.operationMessage(postId)
  if (message?.groupId !== groupId || message.threadId) {
    return null
  }
  const asked = message.remoteAsks ? { remoteAsks: [] } : {}
  if (post) {
    const { remoteAsks: _asks, command: _command, ...words } = post
    return post.author.kind === 'owner' || post.posted ? { ...words, ...asked, turns: [] } : null
  }
  const turn = message.turns.find((candidate) => candidate.operationId === postId)
  return typeof turn?.reply === 'string'
    ? {
        id: postId,
        groupId,
        sequence: message.sequence,
        author: { kind: 'bot', id: turn.botId, name: turn.botName },
        posted: true,
        text: stripQuietBotMarker(turn.reply),
        createdAt: message.createdAt,
        ...asked,
        turns: []
      }
    : null
}

/** The post a new thread opens from, or a refusal the caller can act on. */
export function requireGroupThreadRoot(
  groups: BotGroupRuntime,
  groupId: string,
  postId: string
): Pick<BotGroupThread, 'rootPostId' | 'title' | 'replyMode'> {
  const root = groupThreadRoot(groups, groupId, postId)
  if (!root) {
    throw new InvalidArgumentError(
      'A thread opens from a finished message in the group’s original room.'
    )
  }
  const text = groups.db.botGroups.marks.readBotGroupEdits([postId]).get(postId) ?? root.text
  const title = cutBotGroupThreadTitle(botGroupMessageSummary({ ...root, text }))
  return {
    rootPostId: postId,
    ...(title ? { title } : {}),
    ...(root.author.kind === 'bot' ? { replyMode: { kind: 'bot', botId: root.author.id } } : {})
  }
}

/** A thread's history led by the post it was opened from, so a member new to it knows the subject. */
export function withGroupThreadRoot(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'id' | 'threads'>,
  threadId: string | undefined,
  history: BotGroupMessage[]
): BotGroupMessage[] {
  const rootPostId = group.threads?.find((thread) => thread.id === threadId)?.rootPostId
  const root = rootPostId ? groupThreadRoot(groups, group.id, rootPostId) : null
  return root ? [root, ...history] : history
}
