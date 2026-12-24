import { defineFixture } from '../../component-fixtures/component-fixture'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import { QuiboNeedsYouView } from './QuiboNeedsYouView'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'

const PR_URL = 'https://github.com/acme/widgets/pull/7'
const facts: QuiboEngineTicket['facts'] = {
  sourceUrl: null,
  branch: 'quibo/ticket-101',
  prNumber: 7,
  prUrl: PR_URL,
  prState: 'open',
  ciState: 'passing',
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: true,
  reviewRounds: 1,
  mergedAt: null,
  revertedBy: null,
  checkedAt: '2026-01-01T00:00:00.000Z'
}
const ticket = (number: number, title: string, reason: string) => ({
  id: String(number),
  key: String(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status: 'needs-approval',
  reason,
  workflowName: 'feature',
  updatedAt: '2026-01-01T00:00:00.000Z',
  facts: null,
  source: null
})

const merge = {
  ...ticket(
    101,
    'Checkout page keeps the cart',
    `Waiting for the merge of pull request #7 on GitHub: CI is green on commit 1a2b3c4d5e6f. verification passed on commit 0f9e8d7c6b5a. ${PR_URL}`
  ),
  facts
}
const result = ticket(
  102,
  'Compare the payment providers',
  'There is no pull request to merge: waiting for the owner to approve the result at merge'
)
const approval = {
  id: 'a1',
  key: 'a1',
  ticketId: result.id,
  cardId: result.cardId,
  ticketTitle: result.title,
  kind: 'approval',
  summary: result.reason,
  createdAt: result.updatedAt,
  status: 'pending',
  canDecide: true,
  ticket: result,
  source: null
}

export const mergeOnGithub = defineFixture({
  width: 900,
  render: () => (
    <div style={QUIBO_SHELL_THEME_VARS} className="dark flex h-80">
      <QuiboNeedsYouView
        activeOrg={null}
        snapshot={null}
        workItems={{
          tickets: [merge, result],
          approvals: [approval],
          needsHumanTickets: [merge, result],
          gateTickets: [merge]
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
  )
})
