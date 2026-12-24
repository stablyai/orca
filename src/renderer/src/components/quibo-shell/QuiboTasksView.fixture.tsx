import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  AT,
  fixtureTab,
  ORG,
  press,
  SNAPSHOT,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'
import { QuiboShell } from './QuiboShell'

const VIEW = '[data-testid="quibo-tasks-view"]'
const ROW = `${VIEW} [data-activity-inbox-row-button]`
const WORKFLOW = {
  name: 'feature',
  steps: ['spec', 'dev', 'test', 'review', 'merge'].map((name) => ({ name }))
}
const ORGANISATION = { ...ORG, stableId: 'org-a1' }

const ticket = (
  number: number,
  title: string,
  status: string,
  workflowName = 'feature'
): QuiboEngineTicket => ({
  id: `ticket-${number}`,
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason: null,
  workflowName,
  updatedAt: AT
})
const TICKETS = [
  ticket(101, 'Checkout page keeps the cart', 'running'),
  ticket(102, 'Retry failed payments', 'needs-owner'),
  ticket(103, 'Order spare servo motors', 'needs-owner'),
  ticket(104, 'Search by order number', 'open'),
  ticket(105, 'Trim the build cache', 'done')
]
const HELD = [
  { ...ticket(106, 'Label the spare parts', 'open'), awaitingLaunch: true },
  { ...ticket(107, 'Calibrate the gripper arm', 'open'), awaitingLaunch: true },
  ...TICKETS
]
const CARDS: NotionTask[] = [
  ['Calibrate the gripper arm', 'In progress', 'in_progress', 'High'],
  ['Order spare servo motors', 'To do', 'todo', 'Medium'],
  ['Write the safety checklist', 'Done', 'done', null]
].map(([title, status, bucket, priority], index) => ({
  organisationId: 'org-a1',
  id: `page-${index}`,
  title: title ?? '',
  url: '',
  status,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listed above
  bucket: bucket as NotionTask['bucket'],
  assignees: ['Ada Sample'],
  priority,
  lastEditedTime: AT
}))

const claim = (ticketId: string, role: string, status: string): QuiboOrgSnapshot['claims'][0] => ({
  ticketId,
  cardId: ticketId,
  ticketTitle: '',
  machineId: 'studio',
  machineName: 'Studio',
  role,
  claimedAt: AT,
  expiresAt: AT,
  status
})
const INTERNAL_TICKETS: QuiboEngineTicket[] = [
  {
    ...ticket(120, 'Check the secrets of every app', 'open'),
    internal: true,
    assignedTo: 'security',
    awaitingLaunch: true,
    lastRun: null
  },
  {
    ...ticket(121, 'Redesign the webhook contract', 'running'),
    internal: true,
    assignedTo: 'architect'
  },
  // The same title as a card, which it is not.
  {
    ...ticket(122, 'Write the safety checklist', 'done'),
    internal: true,
    assignedTo: 'lead',
    lastRun: null
  },
  ...TICKETS.map((entry) => ({
    ...entry,
    lastRun: entry.status === 'open' ? null : { machineId: 'studio', claimedAt: AT }
  }))
]
const WITH_INTERNAL: Partial<QuiboOrgSnapshot> = {
  tickets: INTERNAL_TICKETS,
  claims: [
    claim('ticket-121', 'reviewer', 'running'),
    claim('ticket-101', 'implementer', 'running'),
    claim('ticket-102', 'implementer', 'needs-owner')
  ],
  machines: [{ id: 'studio', name: 'Studio', runAgents: true, lastSeenAt: AT, online: true }]
}

const mirrored = (
  number: number,
  phase: NonNullable<QuiboEngineTicket['external']>['phase'],
  status: string,
  pullRequests: NonNullable<QuiboEngineTicket['external']>['pullRequests'] = [],
  heldBy: string | undefined = 'herdr'
): QuiboEngineTicket => ({
  ...ticket(number, `Mirrored ticket ${number}`, heldBy === 'finished' ? 'done' : 'open'),
  awaitingLaunch: true,
  heldBy,
  externalId: `${number}`.padStart(32, '0'),
  externalKey: `AB-${number}`,
  external: { phase, status, url: null, createdAt: null, pullRequests },
  lastRun: null
})
const pullRequest = (
  repo: string,
  number: number,
  ci: 'passing' | 'failing'
): NonNullable<QuiboEngineTicket['external']>['pullRequests'][number] => ({
  repo,
  number,
  url: `https://github.com/acme/${repo}/pull/${number}`,
  state: 'open',
  ci,
  review: 'pending'
})
const MIRRORED = [
  mirrored(1, 'verification', 'To test', [
    pullRequest('shop-api', 31, 'passing'),
    pullRequest('shop-web', 32, 'failing')
  ]),
  mirrored(2, 'implementation', 'In progress'),
  mirrored(3, 'unknown', 'Review'),
  mirrored(4, 'deploy', 'To be deployed', [], 'outside'),
  { ...mirrored(5, 'spec', 'Not started'), heldBy: undefined },
  mirrored(6, 'done', 'Deployed', [], 'finished')
]
// The card's title changed since, and the first one is only in the engine.
const MIRRORED_CARDS = MIRRORED.slice(1).map((entry): NotionTask => ({
  ...CARDS[0],
  id: (entry.externalId ?? '').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
  title: `Card of ${entry.externalKey}`,
  status: entry.external?.status ?? null
}))

/** The organisation's standing agents, each in a tab of its project's folder. */
const standingStore = (roles: readonly string[]): ComponentFixture['store'] => ({
  settings: getDefaultSettings('/home/fixture'),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  repos: [{ id: 'shop', path: '/work/shop', displayName: 'shop-web' } as Repo],
  worktreesByRepo: {
    shop: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
      {
        id: 'shop',
        repoId: 'shop',
        path: '/work/shop',
        branch: 'refs/heads/main',
        displayName: 'shop-web',
        isMainWorktree: true,
        isArchived: false,
        lastActivityAt: 1
      } as Worktree
    ]
  },
  tabsByWorktree: {
    shop: roles.map((role) =>
      fixtureTab({ id: role, worktreeId: 'shop', name: `acme-robotics-${role}` })
    )
  },
  ptyIdsByTabId: Object.fromEntries(roles.map((role) => [role, [`pty-${role}`]]))
})

function tasks({
  cards = CARDS,
  snapshot,
  notion = { connected: true },
  notionFails,
  board,
  autoStart,
  workflows = [WORKFLOW],
  store = { settings: getDefaultSettings('/home/fixture') },
  interact,
  width = 1100
}: {
  cards?: NotionTask[]
  snapshot?: Partial<QuiboOrgSnapshot>
  notion?: { connected: boolean } | 'unread'
  notionFails?: boolean
  board?: boolean
  autoStart?: QuiboAutoStart
  workflows?: object[]
  store?: ComponentFixture['store']
  interact?: () => Promise<void>
  width?: number
} = {}): ComponentFixture {
  return defineFixture({
    width,
    store,
    setup: () => {
      window.localStorage.clear()
      if (board) {
        window.localStorage.setItem('quibo.tasksLayout', 'board')
      }
      stubShell(
        async () => [ORGANISATION],
        {
          ...SNAPSHOT,
          org: ORGANISATION,
          tickets: TICKETS,
          projects: [
            { id: 'project-1', name: 'shop-web', branch: null, liveSessions: 0 },
            { id: 'project-2', name: 'shop-api', branch: null, liveSessions: 0 }
          ],
          unread: [],
          internalTickets: true,
          syncedAt: new Date().toISOString(),
          ...snapshot
        },
        undefined,
        {
          'notion.status':
            notion === 'unread'
              ? undefined
              : { ...notion, workspace: { botId: 'bot', workspaceName: 'Acme' }, scope: 'own' },
          'quibo.getAutoStart': autoStart,
          'quibo.getOrgDirectory': { status: 'ready', identity: null, members: null, workflows },
          'notion.listTasks': notionFails
            ? { ok: false, error: 'Notion did not accept the saved token.' }
            : {
                ok: true,
                organisationId: 'org-a1',
                dataSourceName: 'Workshop board',
                tasks: cards,
                nextCursor: null
              }
        }
      )()
    },
    interact: async () => {
      await press('quibo-nav-tasks')()
      await waitFor(`${VIEW}:not([aria-busy])`)
      await interact?.()
    },
    render: () => (
      <div className="flex h-[680px]">
        <QuiboShell renderTerminalSlot={() => null} automationsSlot={null} settingsSlot={null} />
      </div>
    )
  })
}

const openNewTicket = async (): Promise<void> => {
  const button = [...document.querySelectorAll<HTMLElement>(`${VIEW} button`)].find(
    (found) => found.innerText.trim() === 'New ticket'
  )
  button?.click()
  await waitFor('[data-testid="quibo-new-ticket"]')
}
const chooseInternal = async (): Promise<void> => {
  await openNewTicket()
  ;(await waitFor('[data-testid="quibo-new-ticket-kind"] [role="radio"]:last-child')).click()
}
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(ROW)]

export const list = tasks()
export const board = tasks({ board: true })
export const narrow = tasks({ width: 640 })
export const narrowBoard = tasks({ width: 640, board: true })
export const notionFailed = tasks({ notionFails: true })
export const notionUnknown = tasks({ notion: 'unread' })
export const engineFailed = tasks({
  snapshot: { online: false, error: 'The engine did not answer.', tickets: [] }
})
export const empty = tasks({ cards: [], snapshot: { tickets: [] } })
export const withDrawer = tasks({
  interact: async () => {
    rows()[0]?.click()
    await waitFor('[data-testid="quibo-ticket-drawer"]')
  }
})
export const waitingForLaunch = tasks({ snapshot: { tickets: HELD } })
export const waitingForLaunchBoard = tasks({ snapshot: { tickets: HELD }, board: true })
export const waitingForLaunchNarrow = tasks({ snapshot: { tickets: HELD }, width: 640 })
export const waitingForLaunchViewer = tasks({
  snapshot: { tickets: HELD, actorRole: 'viewer' }
})
export const newTicket = tasks({
  autoStart: { status: 'ready', enabled: false },
  interact: openNewTicket
})
export const newTicketNoWorkflow = tasks({
  autoStart: { status: 'ready', enabled: false },
  workflows: [],
  interact: openNewTicket
})
export const newTicketAutoStart = tasks({
  autoStart: { status: 'ready', enabled: true },
  interact: openNewTicket
})
export const newTicketOlderEngine = tasks({
  snapshot: { internalTickets: undefined },
  autoStart: { status: 'needs-update', part: 'engine' },
  interact: openNewTicket
})
export const newTicketMissingFields = tasks({
  interact: async () => {
    await openNewTicket()
    ;(await waitFor('[data-testid="quibo-new-ticket"] button[type="submit"]')).click()
    await waitFor('[data-testid="quibo-new-ticket"] [role="alert"]')
  }
})
export const newTicketUnconfirmed = tasks({
  snapshot: { projects: [{ id: 'project-1', name: 'shop-web', branch: null, liveSessions: 0 }] },
  interact: async () => {
    await openNewTicket()
    const title = await waitFor('[data-testid="quibo-new-ticket"] input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      title,
      'Label the spare parts'
    )
    title.dispatchEvent(new Event('input', { bubbles: true }))
    ;(await waitFor('[data-testid="quibo-new-ticket"] button[type="submit"]')).click()
    await waitFor('[data-testid="quibo-new-ticket"] form > [role="alert"]')
  }
})
export const severalHundred = tasks({
  cards: [],
  snapshot: {
    tickets: Array.from({ length: 600 }, (_, index) =>
      ticket(index + 1, `Sample ticket ${index + 1}`, index % 3 === 0 ? 'open' : 'done')
    )
  }
})
export const internal = tasks({ snapshot: WITH_INTERNAL, width: 1400 })
export const internalMedium = tasks({ snapshot: WITH_INTERNAL, width: 1240 })
export const internalNarrow = tasks({ snapshot: WITH_INTERNAL, width: 640 })
export const internalBoard = tasks({ snapshot: WITH_INTERNAL, board: true })
export const internalCollapsed = tasks({
  snapshot: WITH_INTERNAL,
  width: 1400,
  interact: async () => (await waitFor(`${VIEW} section[aria-label="Internal"] button`)).click()
})
export const newInternalTicket = tasks({
  autoStart: { status: 'ready', enabled: false },
  store: standingStore(['lead', 'security']),
  interact: chooseInternal
})
export const newInternalTicketOneAgent = tasks({
  autoStart: { status: 'ready', enabled: true },
  store: standingStore(['architect']),
  interact: chooseInternal
})

const MIRROR = { cards: MIRRORED_CARDS, snapshot: { tickets: MIRRORED } }
export const mirroredTickets = tasks({ ...MIRROR, width: 1500 })
export const mirroredNarrow = tasks({ ...MIRROR, width: 640 })
export const mirroredBoard = tasks({ ...MIRROR, board: true })
export const mirroredDrawer = tasks({
  ...MIRROR,
  width: 1500,
  interact: async () => {
    rows()
      .find((row) => row.innerText.includes('AB-1'))
      ?.click()
    await waitFor('[data-testid="quibo-ticket-drawer"]')
  }
})
const openFilter = async (): Promise<void> => {
  const trigger = await waitFor('[data-testid="quibo-ticket-filter"]')
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await waitFor('[role="menuitemcheckbox"]')
}
export const ticketFilter = tasks({ ...MIRROR, width: 1500, interact: openFilter })
export const finishedShown = tasks({
  ...MIRROR,
  width: 1500,
  interact: async () => {
    await press('quibo-toggle-finished')()
    await waitFor('[data-testid="quibo-toggle-finished"]')
  }
})
export const mirroredPipeline = tasks({
  ...MIRROR,
  width: 1500,
  interact: async () => {
    await press('quibo-nav-factory')()
    await waitFor('[data-testid="quibo-pipeline-row"]')
  }
})
