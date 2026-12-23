import type React from 'react'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboUsageGroup,
  QuiboUsageReport
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { QuiboFactoryView } from './QuiboFactoryView'
import { CLOSED_DRAWER } from './quibo-shell.test-fixture'
import {
  QUIBO_SHELL_THEME_VARS,
  type QuiboClaudeLimits,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { collectQuiboWorkItems } from './quibo-work-items'

const at = '2026-01-01T00:00:00.000Z'
const org: QuiboOrgSummary = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 3,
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
  transport: 'tailnet',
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

const uuid = (number: number): string => `00000${number}-0000-4000-8000-000000000000`
const ticket = (number: number, title: string): QuiboEngineTicket => ({
  id: uuid(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status: 'done',
  reason: null,
  workflowName: 'feature',
  updatedAt: at
})
const seeded: QuiboOrgSnapshot = {
  org,
  online: true,
  error: null,
  actorKind: 'person',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [
    ticket(101, 'Checkout page keeps the cart after sign-in'),
    ticket(102, 'Retry failed payments'),
    ticket(103, 'DEMO-31: Export invoices as CSV')
  ],
  approvals: [],
  claims: [],
  machines: [],
  projects: [],
  syncedAt: at
}
const offlineSnapshot: QuiboOrgSnapshot = {
  ...seeded,
  org: { ...org, online: false },
  online: false,
  error: 'Could not reach this organisation engine right now.',
  tickets: []
}

const group = (
  key: string | null,
  sessions: number,
  cost: number | null,
  scale: number | null,
  unknownSessions = 0
): QuiboUsageGroup => ({
  key,
  sessions,
  unknownSessions,
  tokens:
    scale === null
      ? null
      : {
          input: 1_200 * scale,
          output: 9_400 * scale,
          cacheRead: 810_000 * scale,
          cacheWrite: 42_000 * scale
        },
  cost
})
const known: QuiboUsageReport = {
  status: 'ready',
  currency: 'USD',
  ticket: [
    group(uuid(101), 3, 4.2, 6),
    group(uuid(102), 1, 0.004, 1),
    group(uuid(103), 2, 7.35, 9)
  ],
  agent: [group('claude', 6, 11.554, 16)],
  model: [group('sample-large', 4, 10.1, 11), group('sample-small', 3, 1.454, 5)],
  week: [group('2025-12-22', 2, 7.35, 9), group('2025-12-29', 4, 4.204, 7)]
}
const partlyUnknown: QuiboUsageReport = {
  status: 'ready',
  currency: 'USD',
  ticket: [
    group(uuid(101), 3, 4.2, 6, 1),
    group(uuid(102), 1, null, null, 1),
    group(uuid(103), 2, null, 9, 2)
  ],
  agent: [group('claude', 5, 4.2, 15, 3), group('codex', 1, null, null, 1)],
  model: [
    group('sample-large', 3, 4.2, 6),
    group('sample-unpriced', 2, null, 9, 2),
    group(null, 2, null, null, 2)
  ],
  week: [group('2025-12-29', 6, 4.2, 15, 4)]
}
const nothing: QuiboUsageReport = {
  status: 'ready',
  currency: 'USD',
  ticket: [],
  agent: [],
  model: [],
  week: []
}

type Answer = QuiboUsageReport | 'older-computer' | 'pending'

function stubUsage(local: Answer, paired: Answer = local): () => void {
  const reply = async (answer: Answer): Promise<RuntimeRpcResponse<unknown>> =>
    answer === 'pending'
      ? new Promise(() => {})
      : answer === 'older-computer'
        ? {
            id: 'fixture',
            ok: false,
            error: { code: 'method_not_found', message: 'Unknown method: quibo.getUsage' }
          }
        : { id: 'fixture', ok: true, result: answer, _meta: { runtimeId: 'fixture' } }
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

const noLimits: QuiboClaudeLimits = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}
const overview = (
  computer: QuiboComputerOption,
  snapshot: QuiboOrgSnapshot,
  claudeLimits = noLimits
): QuiboMachineOverview => ({
  computer,
  health: null,
  orgs: [snapshot.org],
  snapshot,
  otherOrgSnapshots: [],
  claudeLimits
})
const studioReading = overview(studio, seeded, {
  fiveHourPercent: 42,
  fiveHourReset: 'resets in 2h 10m',
  weeklyPercent: 18,
  weeklyReset: null
})

const oneComputer = [studioReading]

function Sample({
  computer = studio,
  fleet = oneComputer,
  height = 480
}: {
  computer?: QuiboComputerOption
  fleet?: QuiboMachineOverview[]
  height?: number
}): React.JSX.Element {
  const snapshot = fleet[0].snapshot
  const style: React.CSSProperties = { ...QUIBO_SHELL_THEME_VARS, height }
  return (
    <div className="dark flex" style={style}>
      <QuiboFactoryView
        drawer={CLOSED_DRAWER}
        state={{
          activeComputer: computer,
          snapshot,
          fleet,
          workItems: collectQuiboWorkItems({
            allMachines: Boolean(computer.isAllMachines),
            fleet,
            loaded: snapshot && { snapshot, computerId: 'local' },
            physicalComputers: [studio, builder, laptop]
          }),
          orgsLoading: false,
          refreshAll: async () => {}
        }}
        activeOrg={snapshot?.org ?? org}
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

function costs(
  setup: () => void,
  shows: string,
  sample: React.ComponentProps<typeof Sample> = {},
  then?: ComponentFixture['interact']
): ComponentFixture {
  return defineFixture({
    width: 1120,
    setup,
    render: () => <Sample {...sample} />,
    interact: async (frame) => {
      press(frame, '[role="tab"]', 'Costs')
      await waitFor(frame, shows)
      await then?.(frame)
    }
  })
}

const byGroup =
  (label: string): ComponentFixture['interact'] =>
  (frame) =>
    press(frame, '[role="group"] button', label)

export const normal = costs(stubUsage(known), 'Cost (USD)')
export const byWeek = costs(stubUsage(known), 'Cost (USD)', {}, byGroup('Week'))
export const unknownUsage = costs(stubUsage(partlyUnknown), 'At least')
export const unknownByModel = costs(stubUsage(partlyUnknown), 'At least', {}, byGroup('Model'))
export const empty = costs(stubUsage(nothing), 'No agent sessions')
export const loading = costs(stubUsage('pending'), 'Loading costs')
export const engineOffline = costs(stubUsage(known), 'Engine offline', {
  fleet: [overview(studio, offlineSnapshot)]
})
export const olderEngine = costs(
  stubUsage({ status: 'needs-update', part: 'engine' }),
  'needs a newer version'
)
export const olderComputer = costs(stubUsage('older-computer'), 'needs a newer version')
export const severalComputers = costs(stubUsage(known, 'older-computer'), 'needs a newer version', {
  computer: allMachines,
  height: 860,
  fleet: [studioReading, overview(builder, seeded), overview(laptop, offlineSnapshot)]
})
export const ticketOpensPipeline = costs(stubUsage(known), 'Cost (USD)', {}, async (frame) => {
  press(frame, '[data-testid="quibo-costs-row"] button', 'Retry failed payments')
  await waitFor(frame, '1 of 3')
})
