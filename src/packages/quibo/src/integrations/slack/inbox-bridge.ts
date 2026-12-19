import type { FactoryMessage, MessagesClient } from '../../bridge/mcp-client'
import { statusCard, textMessage, type SlackMessage, type SlackTicketSummary } from './cards'
import type { SlackInbound } from './events'

export type SlackThreadTarget = { to: string; ticket?: string }

export type SlackBridgeDeps = {
  /** Anyone in a channel can post, so nobody is let through unless listed. */
  allowedUserIds: readonly string[]
  /** Newest first. */
  tickets: () => Promise<SlackTicketSummary[]>
  sendMessage: MessagesClient['sendMessage']
  threadTarget: (channelId: string, threadTs: string) => SlackThreadTarget | undefined
}

const LISTED_TICKETS = 10
const REMEMBERED_EVENTS = 500
const USAGE = 'Usage: `/quibo status [ticket]`'

export function createSlackInboxBridge(deps: SlackBridgeDeps) {
  const delivered = new Set<string>()

  async function status(ticketId: string | undefined): Promise<SlackMessage> {
    const tickets = await deps.tickets()
    return statusCard(
      ticketId
        ? tickets.filter((ticket) => ticket.id.toLowerCase() === ticketId.toLowerCase())
        : tickets.slice(0, LISTED_TICKETS)
    )
  }

  return {
    /** Returns what to answer in Slack, if anything. */
    async handle(inbound: SlackInbound): Promise<SlackMessage | null> {
      if (inbound.type !== 'command' && inbound.type !== 'thread-reply') {
        return null
      }
      if (!deps.allowedUserIds.includes(inbound.userId)) {
        return null
      }
      if (inbound.type === 'command') {
        const [subcommand, ticketId] = inbound.args
        if (inbound.command !== '/quibo' || subcommand !== 'status') {
          return { text: USAGE, blocks: [] }
        }
        return status(ticketId)
      }
      const target = deps.threadTarget(inbound.channelId, inbound.threadTs)
      // Slack redelivers an event it thinks was missed, even while the first send is running.
      if (!target || delivered.has(inbound.eventId)) {
        return null
      }
      delivered.add(inbound.eventId)
      if (delivered.size > REMEMBERED_EVENTS) {
        delivered.delete(delivered.values().next().value ?? '')
      }
      try {
        await deps.sendMessage({ ...target, text: `Slack ${inbound.userId}: ${inbound.text}` })
      } catch (error) {
        delivered.delete(inbound.eventId)
        throw error
      }
      return null
    }
  }
}

/** An Inbox message as a post for its Slack thread. */
export function threadMessage(message: FactoryMessage): SlackMessage {
  return textMessage(`${message.sender}: ${message.text}`)
}
