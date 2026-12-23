import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboProjectSummary
} from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  ORG,
  pairedStore,
  type OrgsAnswer,
  stubShell,
  shell,
  waitFor,
  settled,
  selectComputer,
  AGENT_TICKETS,
  agentSnapshot,
  HEALTH,
  agentWorkspace,
  AGENT_STORE,
  press
} from './quibo-shell.test-fixture'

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

const selectMini = (): Promise<void> => selectComputer('mini')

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
  await selectComputer('all')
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

export const navigation = navShell(NAV_ORGS, settled)

export const orgMenu = navShell(NAV_ORGS, openMenu('quibo-org-menu'))

export const personalMenu = navShell(NAV_ORGS, openMenu('quibo-personal-menu'))

export const moreOpen = navShell(NAV_ORGS, async () => {
  await press('quibo-nav-more')()
  // The other fixtures share this storage and start with More closed.
  window.localStorage.removeItem('quibo.sidebarMoreOpen')
})

const project = (name: string, remote: string | null): QuiboProjectSummary => ({
  id: name,
  name,
  branch: null,
  liveSessions: 0,
  repo: { remote, path: remote ? null : `/work/${name}` }
})

/** `docs-site` is another organisation's repository, so it must not be listed. */
const APPS_STORE: ComponentFixture['store'] = {
  ...AGENT_STORE,
  repos: ['shop', 'warehouse', 'docs-site'].map(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
    (id) => ({ id, path: `/work/${id}`, displayName: id }) as Repo
  )
}

function appsShell(
  answer: Partial<QuiboOrgSnapshot>,
  openRow?: string,
  store = APPS_STORE,
  width = 1100
): ComponentFixture {
  const snapshot = { ...agentSnapshot(NAV_ORGS[0], AGENT_TICKETS), unread: [], ...answer }
  const interact = async (): Promise<void> => {
    await press('quibo-nav-apps')()
    const rows = document.querySelectorAll<HTMLElement>('[data-testid="quibo-apps-view"] li button')
    ;[...rows].find((row) => row.textContent?.includes(openRow ?? '\n'))?.click()
  }
  return {
    ...shell(async () => NAV_ORGS, interact, width, store),
    setup: stubShell(async () => NAV_ORGS, snapshot, HEALTH)
  }
}

const APPS = [
  project('shop', 'github.com/acme/shop'),
  project('payments-api', 'github.com/acme/payments-api'),
  project('warehouse', null)
]

export const apps = appsShell({ projects: APPS }, 'payments-api')

export const appsNoWorkspace = appsShell({ projects: APPS }, 'warehouse')

export const appsNarrow = appsShell({ projects: APPS }, 'payments-api', APPS_STORE, 640)

export const appsEmpty = appsShell({ projects: [] })

export const appsUnread = appsShell({ projects: [], unread: ['projects'] })

export const longOrganisationName = navShell(
  [{ ...LONG_ORG, id: 'northwind', online: false }, ...NAV_ORGS],
  settled
)
