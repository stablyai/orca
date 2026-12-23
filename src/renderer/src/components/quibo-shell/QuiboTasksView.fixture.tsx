import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { AT, ORG, press, SNAPSHOT, stubShell, waitFor } from './quibo-shell.test-fixture'
import { QuiboShell } from './QuiboShell'

const VIEW = '[data-testid="quibo-tasks-view"]'
const ROW = `${VIEW} [data-activity-inbox-row-button]`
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

function tasks({
  cards = CARDS,
  snapshot,
  notion = { connected: true },
  notionFails,
  board,
  autoStart,
  interact,
  width = 1100
}: {
  cards?: NotionTask[]
  snapshot?: Partial<QuiboOrgSnapshot>
  notion?: { connected: boolean } | 'unread'
  notionFails?: boolean
  board?: boolean
  autoStart?: QuiboAutoStart
  interact?: () => Promise<void>
  width?: number
} = {}): ComponentFixture {
  return defineFixture({
    width,
    store: { settings: getDefaultSettings('/home/fixture') },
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
export const newTicketAutoStart = tasks({
  autoStart: { status: 'ready', enabled: true },
  interact: openNewTicket
})
export const newTicketOlderEngine = tasks({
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
