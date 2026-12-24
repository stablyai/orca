import { defineFixture } from '../../component-fixtures/component-fixture'
import { TICKET_MESSAGES } from './quibo-ticket-messages-sample'
import { QuiboTicketMessages } from './QuiboTicketMessages'

export const all = defineFixture({
  width: 440,
  render: () => <QuiboTicketMessages messages={TICKET_MESSAGES} all />
})
export const unread = defineFixture({
  width: 440,
  render: () => <QuiboTicketMessages messages={{ status: 'unavailable' }} all={false} />
})
