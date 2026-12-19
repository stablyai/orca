// Invented data in the shape of the factory reader and host. Never add real project content.
import { HerdrError } from '../adapters/herdr'
import type { ContextReading } from '../workers/session-context'
import type { HostAdapter, HostAgent } from './host-contract'

const HOUR = 3_600_000
// Fixed per process: the reaper compares it between two reads.
const CLOSED_AT = new Date(Date.now() - 48 * HOUR).toISOString()

/** Fixture mode replaces every database, hub and terminal host with the data below. */
export function isFixtureMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.QUIBO_FIXTURE_MODE === '1'
}

type TicketSeed = [string, string, string, string, Record<string, unknown>]

const TICKETS: TicketSeed[] = [
  ['ET-9901', 'Add dark mode to the settings page', 'queued', 'feature', {}],
  [
    'ET-9902',
    'Export reports as CSV',
    'spec',
    'feature',
    { worker: 'architect', humanGates: ['spec-approval'] }
  ],
  [
    'ET-9903',
    'Fix the date filter on the activity list',
    'implementing',
    'bugfix',
    { worker: 'worker-et-9903', tokens: 48_200, costUsd: 0.62 }
  ],
  [
    'ET-9904',
    'Choose a retention period for old uploads',
    'implementing',
    'feature',
    { worker: 'worker-et-9904', waitsOn: ['human'] }
  ],
  [
    'ET-9905',
    'Paginate the search results',
    'review',
    'feature',
    { worker: 'tester-et-9905', prs: [{ number: 12, status: 'open' }] }
  ],
  [
    'ET-9906',
    'Update the onboarding copy',
    'done',
    'chore',
    { worker: 'worker-et-9906', prs: [{ number: 11, merged: true }] }
  ]
]

// Negative ids never match a stored message, so a stale fixture row cannot be answered.
const MESSAGES = [
  [-1, 'architect', 'human', 'ET-9904', 'How long should old uploads be kept?', true, null, 5],
  [-2, 'worker-et-9903', 'architect', 'ET-9903', 'The fix is ready for review.', false, 1, 3],
  [
    -3,
    'tester-et-9905',
    'worker-et-9905',
    'ET-9905',
    'Please cover the empty page.',
    false,
    null,
    2
  ],
  [-4, 'worker-et-9904', 'architect', 'ET-9904', 'Waiting on the retention period.', false, null, 1]
] as const

export function createFixtureReader(now: number = Date.now()) {
  const ago = (hours: number) => new Date(now - hours * HOUR).toISOString()
  return {
    connection: undefined,
    tickets: async (_limit?: number) =>
      TICKETS.map(([id, title, phase, flow, body]) => ({
        id,
        title,
        phase,
        flow,
        body: { ...body, spec: `Sample ticket: ${title.toLowerCase()}.` }
      })),
    ticketStates: async (ids: string[]) =>
      TICKETS.filter(([id]) => ids.includes(id)).map(([id, , phase]) => ({
        id,
        phase,
        updated_at: CLOSED_AT
      })),
    messages: async ({ recipient, limit }: { recipient?: string; limit?: number } = {}) =>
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
          notified_at: id === -4 ? ago(hours) : null,
          created_at: ago(hours)
        })),
    events: async ({ ticketId }: { ticketId: string; limit?: number }) => [
      {
        id: 2,
        ts: ago(1),
        kind: 'note',
        by: 'architect',
        body: { text: `Sample progress note on ${ticketId}.` }
      },
      { id: 1, ts: ago(6), kind: 'created', by: 'architect', body: { text: 'Queued.' } }
    ],
    close: async () => {}
  }
}

type AgentSeed = [string, HostAgent['kind'], HostAgent['status'], number, number]

// name, runtime, status, context tokens, hours since last activity
const AGENTS: AgentSeed[] = [
  ['architect', 'claude', 'idle', 180_000, 0],
  ['worker-et-9903', 'claude', 'working', 265_000, 0],
  ['worker-et-9904', 'codex', 'blocked', 90_000, 0],
  ['tester-et-9905', 'claude', 'working', 310_000, 0],
  ['worker-et-9906', 'claude', 'done', 40_000, 2]
]

const paneId = (index: number) => `fixture:${index + 1}`

function refuse(): Promise<never> {
  return Promise.reject(
    new HerdrError('failed', 'Fixture mode: there is no real pane behind this agent')
  )
}

export function createFixtureHost(): Pick<
  HostAdapter,
  'agents' | 'close' | 'focus' | 'interrupt' | 'tell'
> {
  return {
    agents: async () =>
      AGENTS.map(([name, kind, status], index) => ({
        paneId: paneId(index),
        seatId: paneId(index),
        name,
        kind,
        cwd: null,
        status,
        alive: true
      })),
    close: refuse,
    focus: refuse,
    interrupt: refuse,
    tell: refuse
  }
}

/** Stands in for the transcript reader, so fixture panes never read session files. */
export function createFixtureContextReader(now: () => number = Date.now) {
  const seed = (agent: HostAgent) => AGENTS.find(([name]) => name === agent.name)
  const read = async (agent: HostAgent): Promise<ContextReading> => {
    const tokens = seed(agent)?.[3] ?? 0
    const level = tokens > 300_000 ? 'alert' : tokens > 250_000 ? 'warn' : 'ok'
    return { state: 'known', tokens, windowTokens: 1_000_000, level }
  }
  const activityAt = async (agent: HostAgent) => now() - (seed(agent)?.[4] ?? 0) * HOUR
  return Object.assign(read, { activityAt })
}
