import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import {
  ORG,
  SNAPSHOT,
  pairedStore,
  stubShell,
  shell,
  waitFor,
  AT,
  AGENT_TICKETS,
  agentSnapshot,
  HEALTH,
  AGENT_STORE,
  press
} from './quibo-shell.test-fixture'

const FAILED_CI: NonNullable<QuiboOrgSnapshot['tickets'][number]['facts']> = {
  sourceUrl: null,
  branch: null,
  prNumber: 31,
  prUrl: null,
  prState: 'open',
  ciState: 'failing',
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: false,
  reviewRounds: null,
  mergedAt: null,
  revertedBy: null,
  checkedAt: AT
}

/** Two tickets wait for a person, one agent waits, and one pull request has failed CI. */
function attentionSnapshot(): QuiboOrgSnapshot {
  const tickets = [
    ...AGENT_TICKETS,
    {
      ...AGENT_TICKETS[0],
      id: '00000107-0000-4000-8000-000000000000',
      number: 107,
      cardId: 'T-107',
      title: 'Update the shipping rates',
      status: 'waiting'
    }
  ]
  const base = agentSnapshot(ORG, tickets)
  return {
    ...base,
    unread: [],
    tickets: base.tickets.map((ticket) =>
      ticket.number === 101 ? { ...ticket, facts: FAILED_CI } : ticket
    )
  }
}

function attentionShell(
  snapshot: QuiboOrgSnapshot,
  interact: ComponentFixture['interact'],
  {
    health = HEALTH,
    store = AGENT_STORE
  }: Partial<{
    health: QuiboMachineHealth
    store: ComponentFixture['store']
  }> = {}
): ComponentFixture {
  return {
    ...shell(async () => [ORG], interact, 1100, store),
    setup: stubShell(async () => [ORG], snapshot, health)
  }
}

const openPopover = (testId: string, ready: string) => async (): Promise<void> => {
  await press(testId)()
  await waitFor(ready)
  await new Promise((resolve) => setTimeout(resolve, 250))
}

const CLEAR = { ...SNAPSHOT, unread: [] }

export const bellAllGroups = attentionShell(
  attentionSnapshot(),
  openPopover('quibo-bell', '[data-bell-group="failed-ci"]')
)

export const bellEmpty = attentionShell(
  CLEAR,
  openPopover('quibo-bell', '[data-testid="quibo-bell-popover"]')
)

export const bellUnread = attentionShell(
  { ...CLEAR, unread: ['approvals'] },
  openPopover('quibo-bell', '[data-testid="quibo-bell-popover"] [role="status"]')
)

export const bellOpenedApproval = attentionShell(attentionSnapshot(), async () => {
  await openPopover('quibo-bell', '[data-bell-group="failed-ci"]')()
  ;(await waitFor('[data-bell-group="approvals"] button:last-child')).click()
  await waitFor('[data-quibo-ticket-drawer] h2')
  await new Promise((resolve) => setTimeout(resolve, 250))
})

const READ_HEALTH: QuiboMachineHealth = {
  ...HEALTH,
  swapUsedGb: 1.2,
  swapTotalGb: 4,
  diskFreeGb: 212,
  diskTotalGb: 494
}
const LOW_RAM: QuiboMachineHealth = {
  ...READ_HEALTH,
  cpuPercent: 82,
  memoryUsedGb: 27.2,
  memoryFreeGb: 4.8,
  memoryFreePercent: 15,
  swapUsedGb: 3.4
}
const openResources = openPopover(
  'quibo-resource-indicator',
  '[data-testid="quibo-resource-popover"]'
)

const openSwitcher = openPopover(
  'quibo-computer-switcher',
  '[data-testid="quibo-computer-popover"]'
)

export const switcherOneComputer = attentionShell(CLEAR, openSwitcher, { health: READ_HEALTH })

export const switcherSeveralComputers = attentionShell(CLEAR, openSwitcher, {
  health: READ_HEALTH,
  store: pairedStore(true)
})

export const switcherOneOffline = attentionShell(CLEAR, openSwitcher, {
  health: READ_HEALTH,
  store: pairedStore(false)
})

export const resourcesOneComputer = attentionShell(CLEAR, openResources, { health: READ_HEALTH })

export const resourcesSeveralComputers = attentionShell(CLEAR, openResources, {
  health: READ_HEALTH,
  store: pairedStore(true)
})

export const resourcesOneOffline = attentionShell(CLEAR, openResources, {
  health: READ_HEALTH,
  store: pairedStore(false)
})

export const resourcesRamPressure = attentionShell(CLEAR, openResources, { health: LOW_RAM })

/** The computer's name still opens the switcher. */
export const resourcesIndicatorHidden = attentionShell(CLEAR, openSwitcher, {
  health: READ_HEALTH,
  store: { ...pairedStore(true), statusBarItems: [] }
})
