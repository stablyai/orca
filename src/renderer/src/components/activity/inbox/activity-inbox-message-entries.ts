// Inbox rows for what agents wrote for their owner, on any of the owner's computers.
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { HostedOwnerMessage } from './owner-messages'

export type MessageEntry = Extract<ActivityInboxEntry, { kind: 'message' }>

/** A pane keeps its leaf when it moves to another tab; leaves are random, so unique across computers too. */
const paneLeaf = (paneKey: string): string => paneKey.slice(paneKey.lastIndexOf(':') + 1)

export function buildMessageEntries(
  messages: readonly HostedOwnerMessage[],
  threads: readonly AgentPaneThread[]
): MessageEntry[] {
  if (messages.length === 0) {
    return []
  }
  const threadByLeaf = new Map(threads.map((thread) => [paneLeaf(thread.paneKey), thread]))
  return messages.map(({ host, message }) => ({
    kind: 'message',
    // Ids are per computer: the same id on two is two rows.
    key: `message:${host.hostId}:${message.id}`,
    at: message.createdAt,
    message,
    host,
    thread: message.paneKey === null ? null : (threadByLeaf.get(paneLeaf(message.paneKey)) ?? null),
    read: false,
    todo: true
  }))
}
