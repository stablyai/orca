export const reviewTicket = (ticket: object): object => ({
  ...ticket,
  id: 'DEMO-110',
  title: 'Stop duplicate email reminders',
  phase: 'review',
  workflow: 'bugfix',
  worker: 'review-1',
  spec: 'Send each reminder once per day.',
  prs: [
    { label: 'PR #38', href: 'https://example.com/pull/38', status: 'checks passed' },
    { label: 'PR #42', href: 'https://example.com/pull/42', status: 'checks failing' }
  ]
})

export const PANELS = {
  hub: true,
  panels: [
    { name: 'ci-results', label: 'CI results', pollSeconds: 60 },
    { name: 'pull-requests', label: 'Pull requests', pollSeconds: 60 }
  ],
  problems: []
}

export const PANEL_CONTENT: Record<string, unknown> = {
  'ci-results': {
    rows: {
      columns: ['Ticket', 'Check', 'Result'],
      rows: [
        { key: '1', cells: ['DEMO-110', 'unit tests', 'passed'], tone: 'success' },
        { key: '2', cells: ['DEMO-111', 'typecheck', 'failed'], tone: 'danger' },
        { key: '3', cells: ['DEMO-112', 'lint', 'running'], tone: 'warning' }
      ],
      truncated: false
    },
    data: null
  },
  'pull-requests': {
    rows: null,
    data: {
      sections: [
        {
          title: 'Open pull requests',
          counters: [
            { label: 'Open', value: 3 },
            { label: 'Failing checks', value: 1 }
          ],
          fields: [{ label: 'Latest', value: 'PR #40 · DEMO-112' }]
        }
      ],
      truncated: false
    }
  }
}

export const MAIL = {
  error: null,
  messages: [
    ['builder-2', 'omar', 'DEMO-108', 'Scroll fix is ready; can you review the approach?', true],
    ['review-1', 'omar', 'DEMO-110', 'Checks passed on PR #38, waiting for your merge.', false],
    ['omar', 'builder-1', 'DEMO-107', 'Archive only notes older than 90 days.', false]
  ].map(([sender, recipient, ticket, text, urgent], index) => ({
    id: index + 1,
    sender,
    recipient,
    ticket,
    text,
    urgent,
    unread: recipient === 'omar',
    mine: recipient === 'omar',
    at: 1_767_000_000_000 + index * 60_000,
    status: recipient === 'omar' ? 'notified' : 'acked'
  }))
}
