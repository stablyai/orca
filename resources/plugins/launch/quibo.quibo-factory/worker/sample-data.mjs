// Invented rows in the shape of the factory reader. Never add real project content.
const HOUR = 3_600_000

const TICKETS = [
  ['DEMO-101', 'Add dark mode to the settings page', 'queued', 'feature', {}],
  [
    'DEMO-102',
    'Export reports as CSV',
    'spec',
    'feature',
    { worker: 'sample-architect', humanGates: ['spec-approval'] }
  ],
  [
    'DEMO-103',
    'Fix the date filter on the activity list',
    'implementing',
    'bugfix',
    { worker: 'sample-builder', tokens: 48_200, costUsd: 0.62 }
  ],
  [
    'DEMO-104',
    'Choose a retention period for old uploads',
    'implementing',
    'feature',
    { worker: 'sample-builder', waitsOn: ['human'] }
  ],
  [
    'DEMO-105',
    'Paginate the search results',
    'review',
    'feature',
    { worker: 'sample-reviewer', prs: [{ number: 12, status: 'open' }] }
  ],
  [
    'DEMO-106',
    'Update the onboarding copy',
    'done',
    'chore',
    { worker: 'sample-builder', prs: [{ number: 11, merged: true }] }
  ]
]

// Negative ids never match a stored message, so a stale sample row cannot be answered.
const MESSAGES = [
  [-1, 'architect', 'human', 'DEMO-104', 'How long should old uploads be kept?', true, null, 5],
  [-2, 'builder', 'architect', 'DEMO-103', 'The fix is ready for review.', false, 1, 3],
  [-3, 'reviewer', 'builder', 'DEMO-105', 'Please cover the empty result page.', false, null, 2]
]

export const SAMPLE_BLOCKED_AGENTS = [
  { paneId: 'sample-pane', name: 'sample-builder', ticketId: 'DEMO-103' }
]

export function createSampleReader(now = Date.now()) {
  const ago = (hours) => new Date(now - hours * HOUR).toISOString()
  return {
    tickets: async () =>
      TICKETS.map(([id, title, phase, flow, body]) => ({
        id,
        title,
        phase,
        flow,
        body: { ...body, spec: `Sample ticket: ${title.toLowerCase()}.` }
      })),
    messages: async ({ recipient, limit } = {}) =>
      MESSAGES.filter((row) => !recipient || row[2] === recipient)
        .slice(0, limit)
        .map(([id, sender, to, ticket, text, urgent, readHours, hours]) => ({
          id,
          sender,
          recipient: to,
          ticket,
          text,
          urgent,
          read_at: readHours === null ? null : ago(readHours),
          created_at: ago(hours)
        })),
    events: async ({ ticketId }) => [
      {
        id: 2,
        ts: ago(1),
        kind: 'note',
        by: 'sample-builder',
        body: { text: `Sample progress note on ${ticketId}.` }
      },
      { id: 1, ts: ago(6), kind: 'created', by: 'sample-architect', body: { text: 'Queued.' } }
    ],
    close: async () => {}
  }
}
