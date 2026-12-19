export type SlackTicketSummary = {
  id: string
  title: string | null
  phase: string | null
  flow?: string | null
}

export type SlackBlock = Record<string, unknown>
export type SlackMessage = { text: string; blocks: SlackBlock[] }

// Block Kit rejects a section longer than this.
const SECTION_LIMIT = 3000

/** Ticket and agent text must not become a mention or a link. */
export function escapeSlackText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function section(text: string): SlackBlock {
  const clipped = text.length > SECTION_LIMIT ? `${text.slice(0, SECTION_LIMIT - 1)}…` : text
  return { type: 'section', text: { type: 'mrkdwn', text: clipped } }
}

function ticketLine(ticket: SlackTicketSummary): string {
  const details = [ticket.phase ?? 'no phase', ticket.flow].filter(Boolean).join(' · ')
  return `*${escapeSlackText(ticket.id)}* ${escapeSlackText(ticket.title ?? 'Untitled')} (${escapeSlackText(details)})`
}

export function textMessage(plain: string): SlackMessage {
  const text = escapeSlackText(plain)
  return { text, blocks: [section(text)] }
}

export function statusCard(tickets: SlackTicketSummary[]): SlackMessage {
  const text = tickets.length === 0 ? 'No matching tickets' : tickets.map(ticketLine).join('\n')
  return { text, blocks: [section(text)] }
}

export function approvalCard(ticket: SlackTicketSummary, question: string): SlackMessage {
  const button = (label: string, actionId: string, style: 'primary' | 'danger'): SlackBlock => ({
    type: 'button',
    text: { type: 'plain_text', text: label },
    action_id: actionId,
    value: ticket.id,
    style
  })
  return {
    text: `Approval needed for ${escapeSlackText(ticket.id)}`,
    blocks: [
      section(ticketLine(ticket)),
      section(escapeSlackText(question)),
      {
        type: 'actions',
        elements: [
          button('Approve', 'quibo_approve', 'primary'),
          button('Reject', 'quibo_reject', 'danger')
        ]
      }
    ]
  }
}
