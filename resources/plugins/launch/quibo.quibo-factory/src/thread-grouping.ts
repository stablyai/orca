import type { InboxMessage } from './inbox-protocol'

export type Thread = {
  key: string
  title: string
  /** Oldest first. */
  messages: InboxMessage[]
}

/** Seats are named `<role>[-<ticket>[-<suffix>]]`. */
export function senderRole(name: string): string {
  return name.toLowerCase().split('-')[0] || 'unknown'
}

/** Groups by ticket ID, else by the unordered agent pair; latest activity first. */
export function groupThreads(messages: InboxMessage[]): Thread[] {
  const threads = new Map<string, Thread>()
  for (const message of [...messages].sort((a, b) => b.id - a.id)) {
    const pair = [message.sender, message.recipient].sort()
    const key = message.ticket ? `ticket:${message.ticket}` : `pair:${JSON.stringify(pair)}`
    const thread = threads.get(key)
    if (thread) {
      thread.messages.unshift(message)
    } else {
      const title = message.ticket || pair.join(' ↔ ')
      threads.set(key, { key, title, messages: [message] })
    }
  }
  return [...threads.values()]
}
