import type React from 'react'
import type {
  QuiboEngineTicket,
  QuiboEvalsReport,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboTicketEvaluation,
  QuiboTicketFacts,
  QuiboTicketOutcome
} from '../../../../shared/quibo/control-room-types'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { QuiboEvalsTab } from './QuiboEvalsTab'
import {
  QUIBO_SHELL_THEME_VARS,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'

const HOUR_MS = 3_600_000
const org: QuiboOrgSummary = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 0,
  runningAgentsCount: 0,
  error: null
}
const studio: QuiboComputerOption = {
  id: 'local',
  label: 'Studio',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null
}
const builder: QuiboComputerOption = {
  ...studio,
  id: 'builder',
  label: 'Builder',
  target: { kind: 'environment', environmentId: 'builder' },
  isLocal: false
}
const laptop: QuiboComputerOption = { ...builder, id: 'laptop', label: 'Laptop' }
const allMachines: QuiboComputerOption = {
  ...studio,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

const TITLES = [
  'Checkout page keeps the cart after sign-in',
  'Retry failed payments',
  'DEMO-31: Export invoices as CSV',
  'Show the delivery date in the cart'
]
const ticket = (number: number): QuiboEngineTicket => ({
  id: `t${number}`,
  number,
  cardId: `T-${number}`,
  title: TITLES[number % TITLES.length],
  body: '',
  status: 'done',
  reason: null,
  workflowName: 'feature',
  updatedAt: '2025-12-30T12:00:00.000Z'
})

type Seed = {
  number: number
  closedAt: string
  facts?: Partial<QuiboTicketFacts> | null
  hours?: number | null
  cost?: number | null
  unknownSessions?: number
  agents?: string[]
  models?: (string | null)[]
} & Pick<QuiboTicketOutcome, 'evaluation' | 'evaluationRun'>
/** Merged by one agent, everything known, unless the seed says otherwise. */
function outcome({ number, closedAt, facts = {}, hours = 5, ...seed }: Seed): QuiboTicketOutcome {
  const { evaluation = null, evaluationRun = null } = seed
  const { cost = 3, unknownSessions = 0, agents = ['claude'], models = ['sample-large'] } = seed
  return {
    ticketId: `t${number}`,
    closedAt,
    startedAt:
      hours === null ? null : new Date(Date.parse(closedAt) - hours * HOUR_MS).toISOString(),
    facts: facts && {
      sourceUrl: null,
      branch: `quibo/ticket-${number}`,
      prNumber: number - 60,
      prUrl: null,
      prState: 'merged',
      ciState: 'passing',
      ciUrl: null,
      previewUrl: null,
      ciFirstPassed: true,
      reviewRounds: 1,
      mergedAt: closedAt,
      revertedBy: null,
      checkedAt: closedAt,
      ...facts
    },
    agents,
    models,
    sessions: agents.length,
    unknownSessions,
    costUsd: cost,
    evaluation,
    evaluationRun
  }
}

const COMMIT = '3f9c2ab14e5d6078b9c0a1d2e3f405162738495a'
const evaluated: QuiboTicketEvaluation = {
  score: 0.625,
  requirements: [
    {
      requirement: 'Keep the cart items when a guest signs in during checkout',
      verdict: 'met',
      evidence: 'src/checkout/merge-cart.ts'
    },
    {
      requirement: 'Ask before replacing an item that is in both carts',
      verdict: 'partly',
      evidence: 'if (saved.has(item.id)) return confirmReplace(item)  // only on the cart page'
    },
    {
      requirement: 'Log each merge for support',
      verdict: 'not-met',
      evidence: 'No logging call in src/checkout/merge-cart.ts'
    },
    {
      requirement: 'Add a test for an expired guest cart',
      verdict: 'met',
      evidence: 'src/checkout/merge-cart.test.ts'
    },
    { requirement: 'Check the page by hand on a phone', verdict: 'cannot-tell', evidence: '' }
  ],
  summary: 'Carts are merged and tested, but merges are not logged and one page never asks.',
  prNumber: 60,
  commitSha: COMMIT,
  model: 'sample-large',
  costUsd: 0.14,
  partial: false,
  evaluatedAt: '2025-12-30T14:05:00.000Z'
}
const scored = (score: number | null): QuiboTicketEvaluation => ({ ...evaluated, score })

const WEEKS = ['2025-12-30', '2025-12-23', '2025-12-16', '2025-12-09']
/** Four weeks of three tickets: first pass falls from 3 of 3 this week to 1 of 3 in the oldest. */
const normalTickets = WEEKS.flatMap((day, week) =>
  [0, 1, 2].map((index) =>
    outcome({
      number: 120 - week * 3 - index,
      closedAt: `${day}T12:00:00.000Z`,
      facts: {
        ciFirstPassed: index >= week || index === 2,
        reviewRounds: 1 + Math.min(week, index),
        revertedBy: week === 2 && index === 0 ? 61 : null
      },
      hours: 4 + week * 9 + index / 2,
      cost: 2.5 + week + index,
      agents: index === 2 ? ['claude', 'codex'] : ['claude'],
      models: index === 0 ? ['sample-small'] : ['sample-large'],
      evaluation: index === 0 ? scored([0.625, 0.9, 0.5, 0.75][week]) : null
    })
  )
)
const noPullRequest: Partial<QuiboTicketFacts> = {
  prNumber: null,
  prState: null,
  ciFirstPassed: null,
  reviewRounds: null,
  mergedAt: null
}
const closedAt = '2025-12-30T12:00:00.000Z'
const unknownTickets = [
  outcome({ number: 120, closedAt }),
  outcome({ number: 119, closedAt, facts: { ciFirstPassed: null }, cost: 1.2, unknownSessions: 1 }),
  outcome({ number: 118, closedAt, facts: noPullRequest }),
  outcome({
    number: 117,
    closedAt,
    facts: null,
    hours: null,
    cost: null,
    agents: [],
    models: []
  }),
  outcome({
    number: 116,
    closedAt,
    facts: { prState: 'closed', mergedAt: null, ciFirstPassed: false },
    cost: null,
    unknownSessions: 1,
    agents: ['codex'],
    models: [null]
  })
]

type Answer = QuiboTicketOutcome[] | 'older-engine' | 'older-computer'

function stubEvals(local: Answer, paired: Answer = local): () => void {
  const reply = (answer: Answer): unknown => {
    if (answer === 'older-computer') {
      const message = 'Unknown method: quibo.getEvals'
      return { id: 'fixture', ok: false, error: { code: 'method_not_found', message } }
    }
    const result: QuiboEvalsReport =
      answer === 'older-engine'
        ? { status: 'needs-update', part: 'engine' }
        : { status: 'ready', tickets: answer }
    return { id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } }
  }
  return () => {
    const { runtime, runtimeEnvironments } = window.api
    Object.assign(window.api, {
      runtime: { ...runtime, call: async () => reply(local) },
      runtimeEnvironments: {
        ...runtimeEnvironments,
        call: async ({ method }: { method: string }) =>
          method === 'status.get' ? createCompatibleRuntimeStatusResponse('builder') : reply(paired)
      }
    })
  }
}

const overview = (computer: QuiboComputerOption, online = true): QuiboMachineOverview => {
  const snapshot: QuiboOrgSnapshot = {
    org: { ...org, online },
    online,
    error: online ? null : 'Could not reach this organisation engine right now.',
    actorKind: 'person',
    notionConnected: false,
    notionDataSourceName: null,
    tickets: online ? Array.from({ length: 12 }, (_, index) => ticket(109 + index)) : [],
    approvals: [],
    claims: [],
    machines: [],
    projects: [],
    syncedAt: closedAt
  }
  return {
    computer,
    health: null,
    orgs: [snapshot.org],
    snapshot,
    otherOrgSnapshots: [],
    claudeLimits: {
      fiveHourPercent: null,
      fiveHourReset: null,
      weeklyPercent: null,
      weeklyReset: null
    }
  }
}

async function waitFor(frame: HTMLElement, text: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (frame.textContent?.includes(text)) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Never showed ${text}`)
}

type Options = {
  groupBy?: string
  /** Then opens the first ticket's evaluation. */
  open?: boolean
  height?: number
  computer?: QuiboComputerOption
  fleet?: QuiboMachineOverview[]
}

function evals(
  setup: () => void,
  shows: string,
  { groupBy, open, height = 480, computer = studio, fleet = [overview(studio)] }: Options = {}
): ComponentFixture {
  const style: React.CSSProperties = { ...QUIBO_SHELL_THEME_VARS, height }
  const state = { activeComputer: computer, snapshot: fleet[0].snapshot, fleet }
  return defineFixture({
    width: 1120,
    setup,
    render: () => (
      <div className="dark flex bg-background text-foreground" style={style}>
        <QuiboEvalsTab state={state} activeOrg={org} onFindInPipeline={() => {}} />
      </div>
    ),
    interact: async (frame) => {
      await waitFor(frame, shows)
      if (groupBy) {
        ;[...frame.querySelectorAll<HTMLElement>('[role="group"] button')]
          .find((button) => button.textContent === groupBy)
          ?.click()
      }
      if (open) {
        await waitFor(frame, 'Start to merge')
        frame.querySelector<HTMLElement>('[data-testid="quibo-evals-row"] [aria-expanded]')?.click()
      }
    }
  })
}

export const normal = evals(stubEvals(normalTickets), 'covers')
export const byAgent = evals(stubEvals(normalTickets), 'covers', { groupBy: 'Agent' })
export const byTicket = evals(stubEvals(normalTickets), 'covers', {
  groupBy: 'Ticket',
  height: 720
})
export const fewTickets = evals(stubEvals(normalTickets.slice(0, 1)), 'too few')
export const unknownFacts = evals(stubEvals(unknownTickets), 'covers', { groupBy: 'Ticket' })
export const unknownByModel = evals(stubEvals(unknownTickets), 'covers', { groupBy: 'Model' })
export const empty = evals(stubEvals([]), 'No tickets done')
export const olderEngine = evals(stubEvals('older-engine'), 'needs a newer version')
export const severalComputers = evals(
  stubEvals(normalTickets, 'older-computer'),
  'Builder needs a newer version',
  {
    computer: allMachines,
    height: 760,
    fleet: [overview(studio), overview(builder), overview(laptop, false)]
  }
)

const at = '2025-12-30T14:00:00.000Z'
const failed = {
  status: 'failed',
  at,
  reason: 'Could not read pull request #60 from GitHub'
} as const
const overBudget = {
  status: 'over-budget',
  at,
  reason:
    'The evaluation budget is used up: $2.70 of $3.00 spent or reserved in 24h, and one evaluation may cost $0.50'
} as const
/** One ticket with its evaluation open, above two plain ones. */
const evaluation = (
  seed: Partial<Seed>,
  options: Options & { withField?: boolean } = {}
): ComponentFixture => {
  const first = outcome({ number: 120, closedAt, ...seed })
  const others = [
    outcome({ number: 119, closedAt, evaluation: scored(1) }),
    outcome({ number: 118, closedAt, evaluation: scored(null) })
  ]
  const tickets =
    options.withField === false
      ? [first, ...others].map((ticket) => ({ ...ticket, evaluation: undefined }))
      : [first, ...others]
  return evals(stubEvals(tickets), 'covers', { groupBy: 'Ticket', open: true, ...options })
}

export const evaluationResult = evaluation({ evaluation: evaluated }, { height: 760 })
export const evaluationPartial = evaluation(
  {
    evaluation: {
      ...evaluated,
      score: 1,
      requirements: evaluated.requirements
        .filter(({ verdict }) => verdict !== 'partly')
        .slice(0, 1),
      summary: 'What could be seen follows the ticket <b>as text, not markup</b>.',
      partial: true,
      model: null,
      costUsd: null
    }
  },
  { height: 560 }
)
export const evaluationNotStarted = evaluation({})
export const evaluationRunning = evaluation({ evaluationRun: { status: 'running', at } })
export const evaluationFailed = evaluation({ evaluationRun: failed })
export const evaluationOverBudget = evaluation({ evaluationRun: overBudget })
export const evaluationFailedAgain = evaluation(
  { evaluation: evaluated, evaluationRun: failed },
  { height: 760 }
)
export const evaluationNoPullRequest = evaluation({ facts: noPullRequest })
export const evaluationOlderEngine = evaluation({}, { withField: false })
export const evaluationNotAPerson = evaluation(
  {},
  {
    fleet: [
      { ...overview(studio), snapshot: { ...overview(studio).snapshot!, actorKind: 'machine' } }
    ]
  }
)
