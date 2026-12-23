import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type {
  QuiboEngineTicket,
  QuiboMachineHealth
} from '../../../../shared/quibo/control-room-types'
import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import {
  AT,
  HEALTH,
  ORG,
  pairedStore,
  selectComputer,
  settled,
  shell,
  SNAPSHOT,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'

const ORGANISATION = { ...ORG, engineUrl: 'http://100.64.0.2:7741', stableId: 'org-a1' }
// Every computer reports the host of its organisation's engine as `address`: here the paired mini.
const LAPTOP: QuiboMachineHealth = {
  ...HEALTH,
  hostname: 'sample-laptop',
  address: '100.64.0.2',
  notionConnected: true
}
const MINI: QuiboMachineHealth = { ...LAPTOP, hostname: 'sample-mini', cpuPercent: 12 }

const tickets = (...statuses: string[]): QuiboEngineTicket[] =>
  statuses.map((status, index) => ({
    // An engine's ids, so a ticket both computers know counts once.
    id: `00000000-0000-4000-8000-00000000000${index}`,
    number: 101 + index,
    cardId: `T-${101 + index}`,
    title: `Sample ticket ${index + 1}`,
    body: '',
    status,
    reason: null,
    workflowName: 'feature',
    updatedAt: AT
  }))

const CARDS: NotionTask[] = (
  [
    ['Calibrate the gripper arm', 'In progress', 'in_progress'],
    ['Check the belt tension', 'To test', 'in_progress'],
    ['Order spare servo motors', 'To do', 'todo'],
    ['Write the safety checklist', 'Done', 'done'],
    ['Paint the old frame', 'Cancelled', 'done'],
    ['Replace the test bench', "Won't do", 'done']
  ] as const
).map(([title, status, bucket], index) => ({
  organisationId: 'org-a1',
  id: `page-${index}`,
  title,
  url: '',
  status,
  bucket,
  assignees: [],
  priority: null,
  lastEditedTime: AT
}))

function home(
  engineTickets: QuiboEngineTicket[],
  {
    cards,
    interact,
    width = 1280
  }: { cards?: NotionTask[]; interact?: () => Promise<void>; width?: number } = {}
): ComponentFixture {
  const connected = cards !== undefined
  return {
    ...shell(
      async () => [ORGANISATION],
      async () => {
        await settled()
        await interact?.()
      },
      width,
      pairedStore(true)
    ),
    setup: () => {
      stubShell(
        async () => [ORGANISATION],
        { ...SNAPSHOT, org: ORGANISATION, tickets: engineTickets, notionConnected: connected },
        LAPTOP,
        {
          'notion.status': {
            connected,
            workspace: connected ? { botId: 'bot', workspaceName: 'Acme' } : null,
            scope: 'own'
          },
          'notion.listTasks': {
            ok: true,
            organisationId: 'org-a1',
            dataSourceName: 'Workshop board',
            tasks: cards ?? [],
            nextCursor: null
          }
        }
      )()
      const { runtimeEnvironments } = window.api
      const { call } = runtimeEnvironments
      Object.assign(runtimeEnvironments, {
        call: async (args: Parameters<typeof call>[0]) =>
          args.method === 'quibo.getMachineHealth'
            ? { id: 'fixture', ok: true, result: MINI, _meta: { runtimeId: 'fixture' } }
            : call(args)
      })
    }
  }
}

const MIXED = tickets('running', 'needs-approval', 'open', 'waiting', 'done', 'cancelled')

export const engineOnAnotherComputer = home(MIXED)
export const engineComputerSelected = home(MIXED, {
  interact: async () => {
    await selectComputer('mini')
    await waitFor('[data-testid="machine-health-card-mini"]')
  }
})
export const allMachines = home(MIXED, {
  interact: async () => {
    await selectComputer('all')
    await waitFor('[data-testid="machine-health-card-mini"]')
  }
})
export const onlyCancelled = home(tickets('cancelled', 'cancelled'))
export const notionWithCancelled = home(tickets('open', 'cancelled'), { cards: CARDS })
export const narrow = home(MIXED, { width: 640 })
