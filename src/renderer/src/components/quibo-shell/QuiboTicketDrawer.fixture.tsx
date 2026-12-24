import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import type {
  QuiboEngineTicket,
  QuiboEvalsReport,
  QuiboOrgSnapshot,
  QuiboUsageReport
} from '../../../../shared/quibo/control-room-types'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboTicketSteps } from '../../../../shared/quibo/ticket-steps'
import type { QuiboTicketChanges } from '../../../../shared/quibo/ticket-changes'
import { ASKED } from './quibo-ticket-messages-sample'
import {
  AGENT_STORE,
  AGENT_TICKETS,
  agentSnapshot,
  AT,
  HEALTH,
  ORG,
  settled,
  shell,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'

const HOUR_MS = 3_600_000
const DRAWER = '[data-quibo-ticket-drawer]'
const ROW = '[data-testid="quibo-tasks-view"] button[aria-selected]:not([role="tab"])'
const EXPAND_HINT = 'Expand for links, full activity, runs & costs'
const PR_URL = 'https://github.com/acme-robotics/shop/pull/31'

const later = (hours: number): string => new Date(Date.parse(AT) + hours * HOUR_MS).toISOString()

const DONE: QuiboEngineTicket = {
  ...AGENT_TICKETS[0],
  id: '00000106-0000-4000-8000-000000000000',
  number: 106,
  cardId: 'T-106',
  title: 'Show the delivery date in the cart',
  status: 'done',
  updatedAt: later(30)
}
const OPEN: QuiboEngineTicket = {
  ...DONE,
  id: '00000104-0000-4000-8000-000000000000',
  number: 104,
  cardId: 'T-104',
  title: 'Export invoices as CSV',
  status: 'open'
}

const base = agentSnapshot(ORG, AGENT_TICKETS)
const SEEDED: QuiboOrgSnapshot = {
  ...base,
  actorKind: 'person',
  unread: [],
  machines: [],
  approvals: [
    {
      id: 'a1',
      ticketId: AGENT_TICKETS[2].id,
      cardId: 'T-105',
      ticketTitle: AGENT_TICKETS[2].title,
      kind: 'merge',
      summary: 'Merge PR #42 into main',
      createdAt: later(3),
      status: 'pending',
      canDecide: true
    }
  ],
  tickets: [
    ...base.tickets.map((ticket): QuiboEngineTicket =>
      ticket.number === 101
        ? {
            ...ticket,
            createdAt: AT,
            updatedAt: later(5),
            body: 'The cart is empty after a sign-in.\n\n- Keep the items\n- Keep the discount code\n\nSee [the cart notes](https://example.com/cart-notes).',
            facts: {
              sourceUrl: 'https://example.com/cards/101',
              branch: 'quibo/checkout-cart',
              prNumber: 31,
              prUrl: PR_URL,
              prState: 'open',
              ciState: 'failing',
              ciUrl: 'https://github.com/acme-robotics/shop/actions/runs/1',
              previewUrl: 'https://preview.example.com',
              ciFirstPassed: false,
              reviewRounds: 1,
              mergedAt: null,
              revertedBy: null,
              checkedAt: AT
            }
          }
        : ticket.number === 102
          ? { ...ticket, reason: 'The payment provider needs a new test key.' }
          : ticket
    ),
    OPEN,
    DONE
  ]
}

const USAGE: QuiboUsageReport = {
  status: 'ready',
  currency: 'USD',
  ticket: [
    {
      key: AGENT_TICKETS[0].id,
      sessions: 3,
      unknownSessions: 0,
      tokens: { input: 7_200, output: 56_400, cacheRead: 4_860_000, cacheWrite: 252_000 },
      cost: 4.2
    }
  ],
  agent: [],
  model: [],
  week: []
}
const EVALS: QuiboEvalsReport = {
  status: 'ready',
  tickets: [
    {
      ticketId: DONE.id,
      startedAt: AT,
      closedAt: later(28),
      facts: null,
      agents: ['sample-agent'],
      models: ['sample-large'],
      sessions: 1,
      unknownSessions: 0,
      costUsd: 1.1,
      evaluationRun: null,
      evaluation: {
        score: 0.75,
        requirements: [
          {
            requirement: 'The cart shows the delivery date',
            verdict: 'met',
            evidence: 'The date is under each item.'
          },
          {
            requirement: 'The date follows the chosen address',
            verdict: 'partly',
            evidence: 'It changes after a reload.'
          }
        ],
        summary: 'Most of the ticket is done.',
        prNumber: 30,
        commitSha: 'abc1234',
        model: 'sample-large',
        costUsd: 0.12,
        partial: false,
        evaluatedAt: later(30)
      }
    }
  ]
}
const STEP_NAMES = ['Spec', 'Build', 'Test', 'Review', 'Merge']
const stepsAt = (place: number | null): QuiboTicketSteps => ({
  status: 'ready',
  steps: STEP_NAMES.map((name) => ({ name })),
  place,
  moves: STEP_NAMES.slice(0, (place ?? -1) + 1).map((name, index) => ({
    at: later(1 + index / 4),
    text: `Reached step ${name} (${index + 1} of ${STEP_NAMES.length})`
  }))
})
const CHANGES: QuiboTicketChanges = {
  status: 'nothing-to-compare',
  reason: 'no-branch'
}

type DrawerFixture = {
  snapshot?: QuiboOrgSnapshot
  width?: number
  /** Where the ticket is in its workflow. */
  place?: number | null
  answers?: Readonly<Record<string, unknown>>
}

const pause = (ms = 250): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function pressLabel(label: string): Promise<void> {
  const button = [...document.querySelectorAll<HTMLElement>(`${DRAWER} button`)].find(
    (found) => found.getAttribute('aria-label') === label || found.textContent?.trim() === label
  )
  if (!button) {
    throw new Error(`No ${label} button in the drawer`)
  }
  button.click()
  await pause()
}

/** Opens a ticket from Pipeline, then presses these buttons in the drawer. */
function pipelineTicket(
  title: string,
  labels: readonly string[] = [],
  { snapshot = SEEDED, width = 1100, place = null, answers }: DrawerFixture = {}
): ComponentFixture {
  return {
    ...shell(
      async () => [ORG],
      async () => {
        await settled()
        ;(await waitFor('[data-testid="quibo-nav-factory"]')).click()
        await waitFor('[data-testid="quibo-pipeline-row"]')
        const row = [...document.querySelectorAll<HTMLElement>('[data-pipeline-ticket]')].find(
          (found) => found.textContent?.includes(title)
        )
        row?.click()
        await waitFor(DRAWER)
        await pause()
        for (const label of labels) {
          await pressLabel(label)
        }
      },
      width,
      AGENT_STORE
    ),
    setup: stubShell(async () => [ORG], snapshot, HEALTH, {
      'quibo.getUsage': USAGE,
      'quibo.getEvals': EVALS,
      'quibo.getTicketChanges': CHANGES,
      'quibo.getTicketSteps': stepsAt(place),
      'quibo.getTicketComments': { status: 'ready', comments: [] },
      ...answers
    })
  }
}

function scrolledTo(section: string, opened: ComponentFixture): ComponentFixture {
  return {
    ...opened,
    interact: async (frame) => {
      await opened.interact?.(frame)
      ;(await waitFor(`${DRAWER} [data-ticket-section="${section}"]`)).scrollIntoView()
    }
  }
}

export const compact = pipelineTicket('Checkout page', [], { place: 2 })
export const expanded = pipelineTicket('Checkout page', ['Expand'], { place: 2 })
export const expandedRest = scrolledTo(
  'activity',
  pipelineTicket('Checkout page', [EXPAND_HINT], { place: 2 })
)
export const fullView = pipelineTicket('Checkout page', ['Open full view'], { place: 2 })
export const narrow = pipelineTicket('Checkout page', [], { width: 640, place: 2 })
export const stepUnknown = pipelineTicket('Checkout page')
export const stepsUnread = pipelineTicket('Retry failed payments', [], {
  answers: { 'quibo.getTicketSteps': undefined }
})
export const needsApproval = pipelineTicket('Search by order number', [], { place: 4 })
export const rejecting = pipelineTicket('Search by order number', ['Reject'], { place: 4 })
export const needsOwner = pipelineTicket('Retry failed payments', [], { place: 1 })
export const question = pipelineTicket('Retry failed payments', [], ASKED)
export const open = pipelineTicket('Export invoices')
const HELD: QuiboOrgSnapshot = {
  ...SEEDED,
  tickets: SEEDED.tickets.map((ticket) =>
    ticket.id === OPEN.id ? { ...ticket, awaitingLaunch: true } : ticket
  )
}
export const internal = pipelineTicket('Export invoices', [], {
  snapshot: {
    ...SEEDED,
    tickets: SEEDED.tickets.map((ticket) =>
      ticket.id === OPEN.id ? { ...ticket, internal: true, assignedTo: 'architect' } : ticket
    )
  }
})
const linkedApps = new Map([
  [AGENT_TICKETS[0].id, 'shop-web'],
  [OPEN.id, 'shop-api'],
  [DONE.id, 'shop-emails']
])
const LINKED: QuiboOrgSnapshot = {
  ...SEEDED,
  tickets: SEEDED.tickets.map((ticket) => ({
    ...ticket,
    ...(linkedApps.has(ticket.id) ? { groupId: 'g', appName: linkedApps.get(ticket.id) } : {}),
    ...(ticket.id === DONE.id && SEEDED.tickets[0].facts
      ? { facts: { ...SEEDED.tickets[0].facts, prNumber: 32, prState: 'merged' as const } }
      : {})
  }))
}
export const linked = scrolledTo(
  'linked-tickets',
  pipelineTicket('Checkout page', [], { place: 2, snapshot: LINKED })
)
export const waitingForLaunch = pipelineTicket('Export invoices', [], { snapshot: HELD })
export const waitingForLaunchFull = pipelineTicket('Export invoices', ['Open full view'], {
  snapshot: HELD
})
export const doneEvaluated = scrolledTo(
  'evaluation',
  pipelineTicket('Show the delivery date', ['Expand'], { place: 5 })
)
export const done = pipelineTicket('Show the delivery date', [], {
  place: 5,
  snapshot: {
    ...SEEDED,
    tickets: SEEDED.tickets.map((ticket) =>
      ticket.id === DONE.id
        ? { ...ticket, lastRun: { machineId: 'studio', claimedAt: later(20) } }
        : ticket
    )
  }
})
export const viewerMayNotDecide = pipelineTicket('Search by order number', [], {
  place: 4,
  snapshot: {
    ...SEEDED,
    actorRole: 'viewer',
    approvals: SEEDED.approvals.map((approval) => ({ ...approval, canDecide: false }))
  }
})
export const olderComputer = pipelineTicket('Checkout page', ['Expand'], {
  snapshot: { ...SEEDED, unread: undefined, claims: [] },
  answers: {
    'quibo.getUsage': { status: 'needs-update', part: 'engine' },
    'quibo.getEvals': undefined,
    'quibo.getTicketSteps': { status: 'needs-update' }
  }
})

function goneTicket(title: string, after: QuiboOrgSnapshot): ComponentFixture {
  const opened = pipelineTicket(title)
  return {
    ...opened,
    interact: async (frame) => {
      await opened.interact?.(frame)
      stubShell(async () => [ORG], after, HEALTH)()
      const refresh = [...document.querySelectorAll<HTMLElement>('button')].find(
        (button) => button.textContent === 'Refresh'
      )
      refresh?.click()
      await pause(600)
    }
  }
}

export const gone = goneTicket('Checkout page', { ...SEEDED, tickets: SEEDED.tickets.slice(1) })
export const unread = goneTicket('Checkout page', { ...SEEDED, tickets: [], unread: ['tickets'] })

const CARD: NotionTask = {
  id: 'card-1',
  title: 'Draft the spring newsletter',
  url: 'https://www.notion.so/card-1',
  status: 'Not started',
  bucket: 'todo',
  assignees: ['Ada Sample'],
  priority: 'High',
  lastEditedTime: AT
}

function notionCard(ok: boolean, labels: readonly string[] = []): ComponentFixture {
  const org = { ...ORG, id: 'sample', name: 'Learning Heroes Sample' }
  const answer = stubShell(async () => [org], { ...SEEDED, org }, HEALTH)
  return {
    ...shell(
      async () => [org],
      async () => {
        await settled()
        ;(await waitFor('[data-testid="quibo-nav-tasks"]')).click()
        await waitFor(ROW)
        const row = [...document.querySelectorAll<HTMLElement>(ROW)].find((found) =>
          found.textContent?.includes(CARD.title)
        )
        row?.click()
        await waitFor(DRAWER)
        await pause()
        for (const label of labels) {
          await pressLabel(label)
        }
      }
    ),
    setup: () => {
      answer()
      Object.assign(window.api, {
        notion: {
          ...window.api.notion,
          status: async () => ({ connected: true, workspace: null }),
          listTasks: async () => ({
            ok: true,
            dataSourceName: 'Sample Board',
            tasks: [CARD],
            nextCursor: null
          }),
          getTask: async () =>
            ok
              ? {
                  ok: true,
                  task: CARD,
                  markdown: 'Three short stories and one picture.',
                  truncated: true,
                  readOnly: true
                }
              : { ok: false, error: 'Synthetic failure' }
        }
      })
    }
  }
}

export const notion = notionCard(true)
export const notionExpanded = notionCard(true, ['Expand'])
export const notionUnread = notionCard(false, ['Expand'])
export const doneWithoutWorkflow = pipelineTicket('Show the delivery date', [], {
  snapshot: {
    ...SEEDED,
    tickets: SEEDED.tickets.map((ticket) =>
      ticket.id === DONE.id
        ? { ...ticket, workflowName: null, facts: SEEDED.tickets[0].facts, pullRequest: null }
        : ticket
    )
  }
})
