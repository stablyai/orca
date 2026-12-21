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
  ],
  pipeline: { ci: 'failing', review: 'pending', merged: false }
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

const SCROLL_FIX = [
  'Scroll fix is ready; can you review the approach?',
  '',
  'The list now saves its offset before a refresh and restores it after the rows render.',
  'Restoring in a layout effect avoids the one-frame jump at the top.'
].join('\n')

const MESSAGE_BODIES: Record<number, string> = { 1: SCROLL_FIX }

export function messageBody(input: unknown): { text: string | null; error: string | null } {
  const id = typeof input === 'object' && input !== null && 'id' in input ? Number(input.id) : 0
  return { text: MESSAGE_BODIES[id] ?? null, error: MESSAGE_BODIES[id] ? null : 'Not found' }
}

export const MAIL = {
  error: null,
  messages: [
    ['builder-2', 'omar', 'DEMO-108', SCROLL_FIX.split('\n')[0], true],
    ['review-1', 'omar', 'DEMO-110', 'Checks passed on PR #38, waiting for your merge.', false],
    ['omar', 'builder-1', 'DEMO-107', 'Archive only notes older than 90 days.', false]
  ].map(([sender, recipient, ticket, text, urgent], index) => ({
    id: index + 1,
    sender,
    recipient,
    ticket,
    text,
    clipped: index === 0,
    urgent,
    unread: recipient === 'omar',
    mine: recipient === 'omar',
    at: 1_767_000_000_000 + index * 60_000,
    status: recipient === 'omar' ? 'notified' : 'acked'
  }))
}

export const PIPELINE: Record<string, { ci?: string; review?: string; merged?: boolean }> = {
  'DEMO-108': { ci: 'pending' },
  'DEMO-110': { ci: 'passing', review: 'pending' },
  'DEMO-111': { ci: 'failing', review: 'changes' },
  'DEMO-112': { ci: 'passing', review: 'approved' },
  'DEMO-113': { ci: 'passing', review: 'approved', merged: true },
  'DEMO-114': { ci: 'passing', review: 'approved', merged: true },
  'DEMO-115': { ci: 'passing', review: 'approved', merged: true }
}

const MEMBERS = {
  organisation: 'Acme',
  members: [
    { id: 'm-1', name: 'Alex Example', role: 'owner' },
    { id: 'm-2', name: 'Robin Demo', role: 'member' }
  ],
  error: null
}

const INSIGHTS = {
  sample: false,
  configured: true,
  error: null,
  traces: [],
  totals: { totalUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  byDay: [],
  byModel: [],
  bySession: []
}

export const SAMPLES: Record<string, unknown> = { members: MEMBERS, insights: INSIGHTS }

// Claimed or pinned cards; the rest are unclaimed, or claimed by a worker on this machine.
export const MACHINES = {
  here: 'MacBook',
  labels: {
    'DEMO-101': 'mini',
    'DEMO-102': 'cloud',
    'DEMO-104': 'mini',
    'DEMO-105': 'cloud',
    'DEMO-110': 'mini',
    'DEMO-113': 'cloud'
  }
}

export const TICKET = {
  id: 'DEMO-104',
  title: 'Export reports as CSV',
  phase: 'spec',
  workflow: 'feature',
  worker: 'spec-1',
  spec: 'Add an **Export CSV** button to the reports page.\n\n- Columns match the table\n- Dates use ISO 8601',
  prs: [],
  reason: '',
  events: [
    { id: 1, at: 1_767_000_000_000, kind: 'claimed', cmd: '', by: 'spec-1', text: '' },
    {
      id: 2,
      at: 1_767_000_600_000,
      kind: 'comment',
      cmd: '',
      by: 'spec-1',
      text: 'Spec ready for review.'
    }
  ],
  truncated: false
}
