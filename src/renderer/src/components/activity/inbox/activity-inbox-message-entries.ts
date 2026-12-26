// Inbox rows for what agents wrote for their owner.
import type { OwnerMessage } from '../../../../../shared/owner-messages/owner-message'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export type MessageEntry = Extract<ActivityInboxEntry, { kind: 'message' }>

/** A pane keeps its leaf when it moves to another tab. */
const paneLeaf = (paneKey: string): string => paneKey.slice(paneKey.lastIndexOf(':') + 1)

export function buildMessageEntries(
  messages: readonly OwnerMessage[],
  threads: readonly AgentPaneThread[]
): MessageEntry[] {
  if (messages.length === 0) {
    return []
  }
  const threadByLeaf = new Map(threads.map((thread) => [paneLeaf(thread.paneKey), thread]))
  return messages.map((message) => ({
    kind: 'message',
    key: `message:${message.id}`,
    at: message.createdAt,
    message,
    thread: message.paneKey === null ? null : (threadByLeaf.get(paneLeaf(message.paneKey)) ?? null),
    read: false,
    todo: true
  }))
}
