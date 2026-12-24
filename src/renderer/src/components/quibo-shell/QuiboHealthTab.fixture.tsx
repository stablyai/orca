import type React from 'react'
import type { QuiboFailureReport } from '../../../../shared/quibo/control-room-types'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { QuiboFactoryView } from './QuiboFactoryView'
import { CLOSED_DRAWER } from './quibo-shell.test-fixture'
import {
  QUIBO_SHELL_THEME_VARS,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import {
  MINUTE,
  DAY,
  ago,
  org,
  studio,
  builder,
  laptop,
  allMachines,
  uuid,
  ticket,
  claim,
  machine,
  snapshot,
  health,
  overview
} from './quibo-health-test-fixture'
import { collectQuiboWorkItems } from './quibo-work-items'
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
        drawer={CLOSED_DRAWER}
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
export const heldForLaunch = healthTab(
  {
    fleet: [
      overview(
        studio,
        snapshot({
          tickets: [
            ...snapshot().tickets,
            { ...ticket(120, 'Label the spare parts', 'open'), awaitingLaunch: true }
          ]
        }),
        health('studio')
      )
    ]
  },
  'waits for someone to press Launch'
)
/** Two of three runs wait for a person, so one of the two slots is free. T-102 also failed before. */
export const agentsWaiting = healthTab(
  {
    fleet: [
      overview(
        studio,
        snapshot({
          tickets: [
            ...snapshot().tickets,
            ticket(102, 'Retry failed payments', 'needs-owner', 'Which retry limit should I use?'),
            ticket(105, 'Faster product search', 'needs-approval')
          ],
          claims: [
            claim(101, 'studio'),
            claim(102, 'studio', 'needs-owner'),
            claim(105, 'studio', 'needs-approval')
          ]
        }),
        health('studio')
      )
    ]
  },
  '2 waiting',
  failing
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
          machine('travel', {
            runAgents: false,
            online: false,
            lastSeenAt: null,
            neverConnected: true
          }),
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
