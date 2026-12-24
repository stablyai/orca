import { defineFixture } from '../../component-fixtures/component-fixture'
import { QuiboNeedsYouView } from './QuiboNeedsYouView'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import { QuiboAnswerAgent } from './QuiboAnswerAgent'
import { TICKET_MESSAGES } from './quibo-ticket-messages-sample'
import { QuiboTicketMessages } from './QuiboTicketMessages'

const ticket = {
  id: '102',
  key: '102',
  number: 102,
  cardId: 'T-102',
  title: 'Retry failed payments',
  body: '',
  status: 'needs-owner',
  reason: 'The payment provider needs a new test key.',
  workflowName: 'feature',
  updatedAt: '2026-01-05T09:08:00.000Z',
  facts: null,
  source: {
    computerId: 'studio',
    computerName: 'studio',
    target: { kind: 'local' as const },
    orgName: 'Acme'
  }
}

export const underTheQuestion = defineFixture({
  width: 460,
  render: () => (
    <QuiboTicketMessages messages={TICKET_MESSAGES} all={false}>
      <QuiboAnswerAgent
        ticket={ticket}
        state={{ busyActionId: null, actionNotice: null, answerTicket: async () => true }}
      />
    </QuiboTicketMessages>
  )
})

export const inNeedsYou = defineFixture({
  width: 900,
  render: () => (
    <div style={QUIBO_SHELL_THEME_VARS} className="dark flex h-96">
      <QuiboNeedsYouView
        activeOrg={null}
        snapshot={null}
        workItems={{
          tickets: [ticket],
          approvals: [],
          needsHumanTickets: [ticket],
          gateTickets: [ticket]
        }}
        showComputer={false}
        busyActionId={null}
        actionNotice={null}
        onDecide={() => {}}
        onLaunchTicket={() => {}}
        onAnswerTicket={async () => true}
        onRefresh={() => {}}
      />
    </div>
  ),
  interact: (frame) => {
    const answer = [...frame.querySelectorAll('button')].find(
      (button) => button.textContent === 'Answer'
    )
    answer?.click()
  }
})
