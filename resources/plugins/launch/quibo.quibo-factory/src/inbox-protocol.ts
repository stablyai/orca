// The inbox panel and worker contract.
export type InboxMessage = {
  id: number
  sender: string
  recipient: string
  ticket: string
  /** At most 2000 characters; `clipped` says the stored body is longer. */
  text: string
  clipped?: boolean
  urgent: boolean
  unread: boolean
  /** Addressed to the human, so theirs to ack. */
  mine: boolean
  at: number
  status: 'queued' | 'notified' | 'acked' | 'replied'
}

export type Inbox = { messages: InboxMessage[]; error: string | null; sample?: boolean }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    messages: { input: null; output: Inbox }
    'messages-revision': { input: null; output: number }
    send: { input: { to: string; text: string; ticket: string }; output: { error: string | null } }
    message: { input: { id: number }; output: { text: string | null; error: string | null } }
    ack: { input: { id: number }; output: { error: string | null } }
    reply: { input: { id: number; text: string }; output: { error: string | null } }
  }
}
