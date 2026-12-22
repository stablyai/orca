import type React from 'react'
import type {
  QuiboAgentClaim,
  QuiboEngineTicket,
  QuiboFailureReport,
  QuiboMachineHealth,
  QuiboMachineSummary,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { QuiboFactoryView } from './QuiboFactoryView'
import {
  QUIBO_SHELL_THEME_VARS,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { collectQuiboWorkItems } from './quibo-work-items'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString()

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
  label: 'This computer',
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
  transport: 'tailnet',
  isLocal: false
}
const laptop: QuiboComputerOption = {
  ...builder,
  id: 'laptop',
  label: 'Laptop',
  target: { kind: 'environment', environmentId: 'laptop' },
  online: false,
  connection: 'offline'
}
const allMachines: QuiboComputerOption = {
  ...studio,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

const uuid = (number: number): string => `00000${number}-0000-4000-8000-000000000000`
const ticket = (
  number: number,
  title: string,
  status: string,
  reason: string | null = null,
  createdAgo = 3 * DAY
): QuiboEngineTicket => ({
  id: uuid(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason,
  workflowName: 'feature',
  createdAt: ago(createdAgo),
  updatedAt: ago(createdAgo / 12)
})
const claim = (number: number, machineId: string): QuiboAgentClaim => ({
  ticketId: uuid(number),
  cardId: `T-${number}`,
  ticketTitle: '',
  machineId,
  machineName: machineId,
  role: null,
  claimedAt: ago(MINUTE),
  expiresAt: ago(-MINUTE),
  status: 'running'
})
const machine = (
  name: string,
  changes: Partial<QuiboMachineSummary> = {}
): QuiboMachineSummary => ({
  id: name,
  name: `${name}.local`,
  kind: 'computer',
  runAgents: true,
  lastSeenAt: ago(10_000),
  online: true,
  maxConcurrent: 2,
  blockedReason: null,
  ...changes
})
const snapshot = (changes: Partial<QuiboOrgSnapshot> = {}): QuiboOrgSnapshot => ({
  org,
  online: true,
  error: null,
  actorKind: 'person',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [
    ticket(101, 'Checkout page keeps the cart after sign-in', 'running'),
    ticket(100, 'Show the delivery date', 'done')
  ],
  approvals: [],
  claims: [claim(101, 'studio')],
  machines: [machine('studio')],
  projects: [],
  unread: [],
  syncedAt: ago(0),
  ...changes
})
const health = (
  hostname: string,
  changes: Partial<QuiboMachineHealth> = {}
): QuiboMachineHealth => ({
  hostname,
  address: null,
  cpuPercent: 31,
  memoryUsedGb: 18.4,
  memoryTotalGb: 32,
  memoryFreeGb: 13.6,
  memoryFreePercent: 43,
  workerSlotsActive: 1,
  workerSlotsMax: 2,
  engineOnline: true,
  notionConnected: false,
  loadAvg1m: 2.41,
  loadAvg5m: 2.1,
  loadAvg15m: 1.87,
  diskTotalGb: 494,
  diskUsedGb: 282,
  diskFreeGb: 212,
  ...changes
})
const overview = (
  computer: QuiboComputerOption,
  reading: QuiboOrgSnapshot | null,
  measured: QuiboMachineHealth | null
): QuiboMachineOverview => ({
  computer,
  health: measured,
  orgs: reading ? [reading.org] : [],
  orgsAnswered: reading !== null,
  snapshot: reading,
  otherOrgSnapshots: [],
  claudeLimits: {
    fiveHourPercent: null,
    fiveHourReset: null,
    weeklyPercent: null,
    weeklyReset: null
  }
})

const none: QuiboFailureReport = { status: 'ready', failures: [] }
const failing: QuiboFailureReport = {
  status: 'ready',
  failures: [
    {
      ticketId: uuid(102),
      failures: 4,
      lastFailedAt: ago(25 * MINUTE),
      lastStep: 'build',
      lastError: 'git push failed: remote rejected (required status check “lint” is missing)'
    },
    {
      ticketId: uuid(103),
      failures: 2,
      lastFailedAt: ago(2 * DAY),
      lastStep: null,
      lastError: 'Queued again after its lease expired'
    }
  ]
}

type Answer = QuiboFailureReport | 'older-computer'

function stubFailures(answer: Answer): () => void {
  const reply = async (): Promise<RuntimeRpcResponse<unknown>> =>
    answer === 'older-computer'
      ? {
          id: 'fixture',
          ok: false,
          error: { code: 'method_not_found', message: 'Unknown method: quibo.getRepeatedFailures' }
        }
      : { id: 'fixture', ok: true, result: answer, _meta: { runtimeId: 'fixture' } }
  return () => {
    const { runtime, runtimeEnvironments } = window.api
    Object.assign(window.api, {
      runtime: { ...runtime, call: reply },
      runtimeEnvironments: {
        ...runtimeEnvironments,
        call: async ({ method }: { method: string }) =>
          method === 'status.get' ? createCompatibleRuntimeStatusResponse('builder') : reply()
      }
    })
  }
}

type SampleProps = {
  computer?: QuiboComputerOption
  fleet: QuiboMachineOverview[]
  height?: number
}

function Sample({ computer = studio, fleet, height = 780 }: SampleProps): React.JSX.Element {
  const loaded = fleet.find((entry) => entry.computer.id === computer.id)?.snapshot ?? null
  const style: React.CSSProperties = { ...QUIBO_SHELL_THEME_VARS, height }
  return (
    <div className="dark flex" style={style}>
      <QuiboFactoryView
        state={{
          activeComputer: computer,
          snapshot: loaded,
          fleet,
          workItems: collectQuiboWorkItems({
            allMachines: Boolean(computer.isAllMachines),
            fleet,
            loaded: loaded && { snapshot: loaded, computerId: computer.id },
            physicalComputers: [studio, builder, laptop]
          }),
          orgsLoading: false,
          refreshAll: async () => {}
        }}
        activeOrg={org}
        repos={[]}
        worktreesByRepo={{}}
        cloudSessions={{}}
        onOpenUrl={() => {}}
        onOpenWorkspace={() => {}}
        onOpenCloudSession={() => {}}
      />
    </div>
  )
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

function press(frame: HTMLElement, selector: string, text: string): void {
  const found = [...frame.querySelectorAll<HTMLElement>(selector)].find((element) =>
    element.textContent?.includes(text)
  )
  // Radix tabs open on focus.
  found?.focus()
  found?.click()
}

function healthTab(
  sample: SampleProps,
  shows: string,
  answer: Answer = none,
  then?: ComponentFixture['interact']
): ComponentFixture {
  return defineFixture({
    width: 1120,
    setup: stubFailures(answer),
    render: () => <Sample {...sample} />,
    interact: async (frame) => {
      press(frame, '[role="tab"]', 'Health')
      await waitFor(frame, shows)
      await then?.(frame)
    }
  })
}

const failingTickets = [
  ticket(102, 'Retry failed payments', 'needs-owner', 'git push failed: remote rejected'),
  ticket(103, 'Export invoices as CSV', 'done')
]
const queued = [
  ticket(104, 'Send a receipt by email', 'open', null, 2 * DAY),
  ticket(105, 'Faster product search', 'needs-approval', '', DAY),
  ticket(
    106,
    'Translate the help pages',
    'waiting',
    'The project budget is used up: 50 spent of 50',
    5 * 60 * MINUTE
  ),
  ticket(107, 'Dark mode for the store', 'open', null, 40 * MINUTE)
]
const fullSlots = snapshot({
  tickets: [
    ticket(101, 'Checkout page keeps the cart after sign-in', 'running'),
    ticket(108, 'Import the price list', 'running'),
    ...queued
  ],
  claims: [claim(101, 'studio'), claim(108, 'studio')]
})
const lowDisk = snapshot({
  tickets: [
    ticket(104, 'Send a receipt by email', 'waiting', 'studio.local is blocked: low disk space')
  ],
  claims: [],
  machines: [machine('studio', { blockedReason: 'low disk space' })]
})
const engineDown = snapshot({
  org: { ...org, online: false, error: 'Could not reach this organisation engine right now.' },
  online: false,
  error: 'Could not reach this organisation engine right now.',
  tickets: [],
  claims: [],
  machines: [],
  unread: undefined
})
const older = {
  ...snapshot(),
  unread: undefined,
  machines: [machine('builder', { maxConcurrent: undefined, blockedReason: undefined })],
  tickets: [{ ...ticket(104, 'Send a receipt by email', 'open'), createdAt: undefined }]
}

const failingSample: SampleProps = {
  fleet: [
    overview(
      studio,
      snapshot({ tickets: [...snapshot().tickets, ...failingTickets] }),
      health('studio')
    )
  ]
}

export const healthy = healthTab(
  { fleet: [overview(studio, snapshot(), health('studio'))] },
  'No problems found'
)
export const slotsFull = healthTab(
  { fleet: [overview(studio, fullSlots, health('studio', { cpuPercent: 88, loadAvg1m: 9.7 }))] },
  'agent slots are in use'
)
export const diskLow = healthTab(
  { fleet: [overview(studio, lowDisk, health('studio', { diskFreeGb: 1.4 }))] },
  'low disk space'
)
export const repeatedFailures = healthTab(failingSample, 'required status check', failing)
export const computerOffline = healthTab(
  { computer: laptop, fleet: [overview(laptop, null, null)] },
  'Could not reach Laptop'
)
export const olderEngine = healthTab(
  { fleet: [overview(studio, snapshot(), health('studio'))] },
  'needs a newer version',
  { status: 'needs-update', part: 'engine' }
)
export const olderComputer = healthTab(
  { computer: builder, fleet: [overview(builder, older, health('builder'))] },
  'needs a newer version',
  'older-computer'
)
const allComputers: SampleProps = {
  computer: allMachines,
  height: 860,
  fleet: [
    overview(
      studio,
      snapshot({
        tickets: [...fullSlots.tickets, ...failingTickets],
        claims: fullSlots.claims,
        machines: [
          machine('studio'),
          machine('builder', { runAgents: false, maxConcurrent: null }),
          machine('laptop', { online: false, lastSeenAt: ago(3 * DAY) }),
          machine('cloud-1', { kind: 'cloud', maxConcurrent: 1, blockedReason: 'low memory' })
        ]
      }),
      health('studio')
    ),
    overview(builder, engineDown, health('builder', { engineOnline: false })),
    overview(laptop, null, null)
  ]
}
export const everyComputer = healthTab(allComputers, 'required status check', failing)
export const everyComputerScrolled = healthTab(allComputers, 'required status', failing, (frame) =>
  frame.querySelector('[data-testid="quibo-health"]')?.scrollTo({ top: 9_999 })
)
export const failureOpensPipeline = healthTab(
  failingSample,
  'required status check',
  failing,
  async (frame) => {
    press(frame, '[data-testid="quibo-health-failure"] button', 'Retry failed payments')
    await waitFor(frame, '1 of 4')
  }
)
