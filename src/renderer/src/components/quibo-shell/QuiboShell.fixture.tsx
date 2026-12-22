import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PluginDeclaredSettingsSnapshot } from '../../../../shared/plugins/contributions/plugin-settings-values'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { QUIBO_FACTORY_PLUGIN_KEY } from '../factory-page/quibo-factory-view'
import { QuiboShell } from './QuiboShell'

const ORG: QuiboOrgSummary = {
  id: 'acme-robotics',
  name: 'Acme Robotics',
  initials: 'AR',
  engineUrl: 'http://127.0.0.1:7741',
  online: true,
  needsYouCount: 0,
  openTasksCount: 1,
  runningAgentsCount: 0,
  error: null
}

const SNAPSHOT: QuiboOrgSnapshot = {
  org: ORG,
  online: true,
  actorKind: 'member',
  actorRole: 'owner',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [],
  approvals: [],
  claims: [],
  machines: [],
  projects: [],
  syncedAt: '2026-01-01T00:00:00.000Z',
  error: null
}

const FACTORY_SETTINGS: PluginDeclaredSettingsSnapshot = {
  settings: [
    {
      key: 'organisations',
      title: 'Organisations',
      description: 'JSON list of {"name", "engineUrl", "engineTokenFile"}.',
      type: 'string',
      multiline: true,
      default: ''
    },
    {
      key: 'engineUrl',
      title: 'Engine URL',
      description: 'Address of a single orgs engine, such as http://127.0.0.1:7741.',
      type: 'string',
      default: ''
    },
    {
      key: 'engineTokenFile',
      title: 'Engine token file',
      description: 'Path to a file holding your engine token, readable by you only (chmod 600).',
      type: 'string',
      default: ''
    }
  ],
  values: { organisations: '', engineUrl: '', engineTokenFile: '' }
}

const MINI_STATUS = createCompatibleRuntimeStatusResponse('mini')

const pairedStore = (online: boolean): ComponentFixture['store'] => ({
  settings: getDefaultSettings('/home/fixture'),
  runtimeEnvironments: [
    {
      id: 'mini',
      name: 'Mac mini',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: 'mini',
      endpoints: [
        { id: 'mini-ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://100.64.0.2:6768' }
      ],
      preferredEndpointId: 'mini-ws'
    }
  ],
  runtimeStatusByEnvironmentId: new Map([
    ['mini', { status: online ? MINI_STATUS.result : null, checkedAt: 1 }]
  ])
})

type OrgsAnswer = () => Promise<QuiboOrgSummary[]>

/** Answers only the calls these fixtures need; every other call fails like an unpaired client. */
function stubShell(
  listOrgs: OrgsAnswer,
  snapshot = SNAPSHOT,
  health?: QuiboMachineHealth
): () => void {
  return () => {
    const { runtime, runtimeEnvironments, plugins } = window.api
    const answer = async (method: string): Promise<RuntimeRpcResponse<unknown>> => {
      const result =
        method === 'quibo.listOrgs'
          ? await listOrgs()
          : method === 'quibo.getOrgSnapshot'
            ? snapshot
            : method === 'quibo.getMachineHealth'
              ? health
              : undefined
      return result === undefined
        ? {
            id: 'fixture',
            ok: false,
            error: { code: 'unavailable', message: 'Not in this fixture' }
          }
        : { id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } }
    }
    Object.assign(window.api, {
      runtime: { ...runtime, call: async (args: { method: string }) => answer(args.method) },
      runtimeEnvironments: {
        ...runtimeEnvironments,
        call: async ({ method }: { method: string }) =>
          method === 'status.get' ? MINI_STATUS : answer(method)
      },
      plugins: {
        ...plugins,
        getSettings: async ({ pluginKey }: { pluginKey: string }) =>
          pluginKey === QUIBO_FACTORY_PLUGIN_KEY ? FACTORY_SETTINGS : null
      }
    })
  }
}

function shell(
  listOrgs: OrgsAnswer,
  interact?: ComponentFixture['interact'],
  width = 1100,
  store: ComponentFixture['store'] = { settings: getDefaultSettings('/home/fixture') }
): ComponentFixture {
  return defineFixture({
    width,
    store,
    setup: stubShell(listOrgs),
    interact,
    render: () => (
      <div className="flex h-[680px]">
        <QuiboShell renderTerminalSlot={() => null} automationsSlot={null} settingsSlot={null} />
      </div>
    )
  })
}

async function waitFor(selector: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const found = document.querySelector<HTMLElement>(selector)
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Nothing matched ${selector}`)
}

const settled = async (): Promise<void> => {
  await waitFor('[data-workspace-shell-content]:not([aria-busy])')
}

async function openWelcomeAction(index: number): Promise<void> {
  await waitFor('[data-testid="quibo-no-org-welcome"]')
  const buttons = document.querySelectorAll<HTMLElement>(
    '[data-testid="quibo-no-org-welcome"] button'
  )
  buttons[index].focus()
  buttons[index].click()
  await waitFor('[role="dialog"]')
}

const noOrgs: OrgsAnswer = async () => []

export const noOrganisation = shell(noOrgs, async () => {
  await waitFor('[data-testid="quibo-no-org-welcome"]')
})

export const noOrganisationNarrow = shell(
  noOrgs,
  async () => {
    await waitFor('[data-testid="quibo-no-org-welcome"]')
  },
  640
)

async function selectMini(): Promise<void> {
  const switcher = await waitFor('[data-testid="quibo-computer-switcher"]')
  switcher.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor('[role="menu"]')
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  items.find((item) => item.textContent?.includes('Mac mini'))?.click()
}

export const remoteNoOrganisation = shell(
  noOrgs,
  async () => {
    await waitFor('[data-testid="quibo-no-org-welcome"]')
    await selectMini()
    await waitFor('[data-testid="quibo-no-org-welcome"] li:only-child')
  },
  1100,
  pairedStore(true)
)

export const remoteOffline = shell(noOrgs, selectMini, 1100, pairedStore(false))

export const loading = shell(() => new Promise(() => {}))

export const offline = shell(async () => {
  throw new Error('Runtime is not running')
}, settled)

export const oneOrganisationWithoutNotion = shell(async () => [ORG], settled)

export const connectOrganisation = shell(noOrgs, () => openWelcomeAction(0))

export const connectComputer = shell(noOrgs, () => openWelcomeAction(1))

export const addMenu = shell(
  async () => [ORG],
  async () => {
    await settled()
    const add = await waitFor('[data-quibo-org-rail] [aria-haspopup="menu"]')
    add.focus()
    add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await waitFor('[role="menu"]')
  }
)

const AT = '2026-01-01T00:00:00.000Z'
const AGENT_TICKETS = [
  { number: 101, title: 'Checkout page keeps the cart', status: 'running' },
  { number: 102, title: 'Retry failed payments', status: 'needs-owner' },
  { number: 105, title: 'Search by order number', status: 'needs-approval' }
].map((ticket) => ({
  ...ticket,
  id: `00000${ticket.number}-0000-4000-8000-000000000000`,
  cardId: `T-${ticket.number}`,
  body: '',
  reason: null,
  workflowName: 'feature',
  updatedAt: AT
}))

const agentSnapshot = (org: QuiboOrgSummary, tickets: typeof AGENT_TICKETS): QuiboOrgSnapshot => ({
  ...SNAPSHOT,
  org,
  tickets,
  claims: tickets.map(({ id, cardId, title, status }) => ({
    ticketId: id,
    cardId,
    ticketTitle: title,
    machineId: 'studio',
    machineName: 'Studio',
    role: 'implementer',
    claimedAt: AT,
    expiresAt: AT,
    status
  }))
})

const HEALTH: QuiboMachineHealth = {
  hostname: 'studio',
  address: null,
  cpuPercent: 31,
  memoryUsedGb: 18.4,
  memoryTotalGb: 32,
  memoryFreeGb: 13.6,
  memoryFreePercent: 43,
  workerSlotsActive: 1,
  workerSlotsMax: 2,
  engineOnline: true,
  notionConnected: false
}

const agentWorkspace = ({ id, number, title }: (typeof AGENT_TICKETS)[number]): Worktree => {
  const slug = `ticket-${number}-${id.slice(0, 8)}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  return {
    id: `shop::${number}`,
    repoId: 'shop',
    path: `/work/quibo-${slug}`,
    branch: `refs/heads/quibo/${slug}`,
    displayName: title,
    isArchived: false,
    lastActivityAt: 1
  } as Worktree
}

const AGENT_STORE: ComponentFixture['store'] = {
  settings: getDefaultSettings('/home/fixture'),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  repos: [{ id: 'shop', path: '/work/shop', displayName: 'shop' } as Repo],
  worktreesByRepo: { shop: AGENT_TICKETS.map(agentWorkspace) }
}

function agentsShell(
  org: QuiboOrgSummary,
  tickets: typeof AGENT_TICKETS,
  health: QuiboMachineHealth,
  store = AGENT_STORE,
  interact: ComponentFixture['interact'] = settled
): ComponentFixture {
  return {
    ...shell(async () => [org], interact, 1280, store),
    setup: stubShell(async () => [org], agentSnapshot(org, tickets), health)
  }
}

const COUNTED = { ...ORG, needsYouCount: 2, openTasksCount: 3 }

/** Three claims with open terminals, two of them waiting for a person: one agent runs. */
export const agentsWaiting = agentsShell(
  { ...COUNTED, runningAgentsCount: 1, waitingAgentsCount: 2 },
  AGENT_TICKETS,
  { ...HEALTH, workerSlotsWaiting: 2 }
)

export const agentsAllWaiting = agentsShell(
  { ...COUNTED, runningAgentsCount: 0, waitingAgentsCount: 2 },
  AGENT_TICKETS.slice(1),
  { ...HEALTH, workerSlotsActive: 0, workerSlotsWaiting: 2 },
  { ...AGENT_STORE, worktreesByRepo: { shop: AGENT_TICKETS.slice(1).map(agentWorkspace) } }
)

const OLDER_HOST = [
  { ...COUNTED, runningAgentsCount: 3 },
  AGENT_TICKETS,
  { ...HEALTH, workerSlotsActive: 3 }
] as const

/** A paired computer whose version still counts every claim as running. */
export const agentsWaitingOlderComputer = agentsShell(
  ...OLDER_HOST,
  pairedStore(true),
  async () => {
    await settled()
    await selectMini()
    await waitFor('[data-testid="machine-health-card-mini"]')
    await waitFor('[data-testid="quibo-sidebar-agents-running"]')
  }
)

/** The same computer in the cards of All Machines, which show each host's own count. */
export const agentsWaitingAllMachines = agentsShell(...OLDER_HOST, pairedStore(true), async () => {
  await settled()
  const switcher = await waitFor('[data-testid="quibo-computer-switcher"]')
  switcher.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor('[role="menu"]')
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  items.find((item) => item.textContent?.includes('All Machines'))?.click()
  const waiting = await waitFor(
    '[data-testid="machine-health-card-mini"] .text-status-warning-text'
  )
  // The other readings still change the layout above it.
  await new Promise((resolve) => setTimeout(resolve, 150))
  waiting.scrollIntoView({ block: 'end' })
})

const NAV_ORGS = [
  { ...ORG, runningAgentsCount: 1, waitingAgentsCount: 2, needsYouCount: 2 },
  { ...ORG, id: 'globex', name: 'Globex Labs', initials: 'GL', online: false }
]
const LONG_ORG = { ...ORG, name: 'Northwind International Trading and Logistics Company' }

function navShell(
  orgs: QuiboOrgSummary[],
  interact: ComponentFixture['interact'],
  store = AGENT_STORE
): ComponentFixture {
  const snapshot = { ...agentSnapshot(orgs[0], AGENT_TICKETS), notionConnected: true }
  return {
    ...shell(async () => orgs, interact, 1100, store),
    setup: stubShell(async () => orgs, snapshot, HEALTH)
  }
}

const openMenu = (testId: string) => async (): Promise<void> => {
  await settled()
  const trigger = await waitFor(`[data-testid="${testId}"]`)
  trigger.focus()
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor('[role="menu"]')
}

const press = (testId: string) => async (): Promise<void> => {
  await settled()
  ;(await waitFor(`[data-testid="${testId}"]`)).click()
}

export const navigation = navShell(NAV_ORGS, settled)

export const orgMenu = navShell(NAV_ORGS, openMenu('quibo-org-menu'))

export const personalMenu = navShell(NAV_ORGS, openMenu('quibo-personal-menu'))

export const moreOpen = navShell(NAV_ORGS, async () => {
  await press('quibo-nav-more')()
  // The other fixtures share this storage and start with More closed.
  window.localStorage.removeItem('quibo.sidebarMoreOpen')
})

export const apps = navShell(NAV_ORGS, press('quibo-nav-apps'), {
  ...AGENT_STORE,
  repos: ['shop', 'warehouse', 'docs-site'].map(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
    (id) => ({ id, path: `/work/${id}`, displayName: id }) as Repo
  )
})

export const longOrganisationName = navShell(
  [{ ...LONG_ORG, id: 'northwind', online: false }, ...NAV_ORGS],
  settled
)
