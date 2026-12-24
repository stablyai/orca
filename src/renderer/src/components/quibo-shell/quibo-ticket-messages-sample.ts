import type { QuiboTicketComments } from '../../../../shared/quibo/ticket-comments'

/** Made-up messages for the fixtures. */
export const TICKET_MESSAGES: QuiboTicketComments = {
  status: 'ready',
  comments: [
    {
      id: 'plan',
      at: '2026-01-05T09:02:00.000Z',
      text: 'I read the payment code. The retry goes in `retry.ts`.'
    },
    {
      id: 'question',
      at: '2026-01-05T09:08:00.000Z',
      text: 'The sandbox refuses my key.\n\n**Which key should I use?**\n\n- Make a new test key\n- Use the one the shop team has'
    }
  ]
}

export const ASKED = { place: 1, answers: { 'quibo.getTicketComments': TICKET_MESSAGES } }
