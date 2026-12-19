// The inbox panel and worker contract.
export type InboxMessage = {
  id: number
  sender: string
  recipient: string
  ticket: string
  text: string
  urgent: boolean
  unread: boolean
  at: number
}

export type Inbox = { messages: InboxMessage[]; error: string | null }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    messages: { input: null; output: Inbox }
  }
}
