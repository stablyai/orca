import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { NotionConnectionStatus } from '../../../../shared/notion/notion-types'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { QuiboShell } from './QuiboShell'

const org = (stableId: string, name: string, initials: string): QuiboOrgSummary => ({
  id: name.toLowerCase().replace(' ', '-'),
  stableId,
  name,
  initials,
  engineUrl: 'http://127.0.0.1:7741',
  online: true,
  needsYouCount: 0,
  openTasksCount: 1,
  runningAgentsCount: 0,
  error: null
})
const ACME = org('org-a1', 'Acme Robotics', 'AR')
const BIRCH = org('org-b2', 'Birch Studio', 'BS')

const snapshotOf = (of: QuiboOrgSummary, notionConnected: boolean): QuiboOrgSnapshot => ({
  org: of,
  online: true,
  actorKind: 'member',
  actorRole: 'owner',
  notionConnected,
  notionDataSourceName: null,
  tickets: [
    {
      id: `ticket-${of.id}`,
      number: 12,
      cardId: 'T-12',
      title: `Set up the ${of.name} build`,
      body: '',
      status: 'open',
      reason: null,
      workflowName: 'feature',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  ],
  approvals: [],
  claims: [],
  machines: [],
  projects: [],
  syncedAt: '2026-01-01T00:00:00.000Z',
  error: null
})

const TITLES: Record<string, [string, string, NotionTask['bucket']][]> = {
  'org-a1': [
    ['Calibrate the gripper arm', 'In progress', 'in_progress'],
    ['Order spare servo motors', 'To do', 'todo'],
    ['Write the safety checklist', 'Done', 'done']
  ],
  'org-b2': [
    ['Pick the spring colour palette', 'To do', 'todo'],
    ['Send the logo drafts', 'In review', 'in_progress']
  ]
}
const tasksOf = (organisationId: string): NotionTask[] =>
  (TITLES[organisationId] ?? []).map(([title, status, bucket], index) => ({
    organisationId,
    id: `${organisationId}-page-${index}`,
    title,
    url: '',
    status,
    bucket,
    assignees: ['Ada Sample'],
    priority: null,
    lastEditedTime: '2026-01-01T00:00:00.000Z'
  }))

const connectedTo = (workspaceName: string): NotionConnectionStatus => ({
  connected: true,
  workspace: { botId: `bot-${workspaceName}`, botName: null, workspaceName }
})
const own = (workspaceName: string): NotionConnectionStatus => ({
  ...connectedTo(workspaceName),
  scope: 'own'
})
const NOT_CONNECTED: NotionConnectionStatus = { connected: false, workspace: null, scope: 'own' }

type Statuses = Record<string, NotionConnectionStatus>
type CallArgs = { method: string; params?: { organisationId?: string; orgName?: string } }

function shell({
  orgs = async () => [ACME, BIRCH],
  statuses,
  slow,
  savedWhileListing = false,
  interact
}: {
  orgs?: () => Promise<QuiboOrgSummary[]>
  statuses: Statuses
  /** This organisation's tasks answer late. */
  slow?: string
  /** A database is saved, and Notion never answers with its list. */
  savedWhileListing?: boolean
  interact: ComponentFixture['interact']
}): ComponentFixture {
  const answers: Record<string, (params: NonNullable<CallArgs['params']>) => unknown> = {
    'quibo.listOrgs': orgs,
    'quibo.getOrgSnapshot': ({ orgName }) => {
      const found = orgName === BIRCH.name ? BIRCH : ACME
      return snapshotOf(found, Boolean(statuses[found.stableId ?? '']?.connected))
    },
    'notion.status': ({ organisationId = '' }) => statuses[organisationId],
    'notion.listTasks': async ({ organisationId = '' }) => {
      if (organisationId === slow) {
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      return {
        ok: true,
        organisationId,
        dataSourceName: 'Tasks',
        tasks: tasksOf(organisationId),
        nextCursor: null
      }
    },
    'notion.getTask': ({ organisationId = '' }) => ({
      ok: true,
      organisationId,
      task: tasksOf(organisationId)[0],
      markdown: 'Synthetic page text.',
      truncated: false
    }),
    'notion.getTaskMappings': () => ({
      default: savedWhileListing
        ? {
            dataSourceId: 'ds-1',
            dataSourceName: 'Sample board',
            statusPropertyId: null,
            assigneePropertyId: null,
            priorityPropertyId: null,
            statusBuckets: {}
          }
        : null,
      repos: {}
    }),
    'notion.listDataSources': () =>
      savedWhileListing
        ? new Promise(() => {})
        : { ok: true, dataSources: [{ id: 'ds-1', name: 'Sample board' }], truncated: false }
  }
  return defineFixture({
    width: 1100,
    store: { settings: getDefaultSettings('/home/fixture') },
    setup: () => {
      window.localStorage.clear()
      const { runtime, plugins } = window.api
      Object.assign(window.api, {
        plugins: { ...plugins, statusBarState: async () => ({}) },
        runtime: {
          ...runtime,
          call: async ({ method, params }: CallArgs) => {
            const result = await answers[method]?.(params ?? {})
            return result === undefined
              ? { id: 'f', ok: false, error: { code: 'unavailable', message: 'Not in fixture' } }
              : { id: 'f', ok: true, result, _meta: { runtimeId: 'f' } }
          }
        }
      })
    },
    interact,
    render: () => (
      <div className="flex h-[620px]">
        <QuiboShell renderTerminalSlot={() => null} automationsSlot={null} settingsSlot={null} />
      </div>
    )
  })
}

async function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const found = read()
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const element = (selector: string): Promise<HTMLElement> =>
  until(() => document.querySelector<HTMLElement>(selector), selector)
const text = (value: string): Promise<true> =>
  until(() => document.body.innerText.includes(value) || null, value).then(() => true)

async function openTasks(): Promise<void> {
  const link = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('button')].find((button) =>
        button.innerText.trim().startsWith('Tasks')
      ),
    'Tasks'
  )
  link.click()
  await element('[data-testid="quibo-tasks-view"]')
}
async function selectOrg(name: string): Promise<void> {
  const button = await element(`[data-quibo-org-rail] button[aria-label*="${name}"]`)
  button.click()
}

const SHARED: NotionConnectionStatus = {
  ...connectedTo('Sample Workspace'),
  scope: 'shared',
  candidates: [
    { id: 'org-a1', name: ACME.name },
    { id: 'org-b2', name: BIRCH.name }
  ]
}

export const ownerPrompt = shell({
  statuses: { 'org-a1': SHARED, 'org-b2': SHARED },
  interact: async () => {
    await openTasks()
    await element('[data-testid="quibo-notion-owner-prompt"]')
  }
})

export const withoutNotion = shell({
  statuses: { 'org-a1': own('Acme'), 'org-b2': NOT_CONNECTED },
  interact: async () => {
    await openTasks()
    await selectOrg(BIRCH.name)
    await element('[data-testid="quibo-notion-connect-bar"]')
    await text('Birch Studio build')
  }
})

export const connectDialog = shell({
  statuses: { 'org-a1': NOT_CONNECTED, 'org-b2': NOT_CONNECTED },
  interact: async () => {
    await openTasks()
    const bar = await element('[data-testid="quibo-notion-connect-bar"]')
    bar.querySelector('button')?.click()
    await element('[data-testid="quibo-notion-setup"]')
  }
})

async function openNotionSetup(): Promise<HTMLElement> {
  await openTasks()
  await text('Calibrate')
  const view = await element('[data-testid="quibo-tasks-view"]')
  const open = [...view.querySelectorAll<HTMLElement>('button')].find(
    (button) => button.innerText.trim() === 'Notion'
  )
  open?.click()
  return element('[data-testid="quibo-notion-setup"] [role="combobox"]')
}

export const chooseDatabase = shell({
  statuses: { 'org-a1': own('Acme'), 'org-b2': NOT_CONNECTED },
  interact: async () => {
    await openNotionSetup()
  }
})

export const savedDatabaseBeforeList = shell({
  statuses: { 'org-a1': own('Acme'), 'org-b2': NOT_CONNECTED },
  savedWhileListing: true,
  interact: async () => {
    const picker = await openNotionSetup()
    await until(() => picker.innerText.includes('Sample board'), 'the saved database')
  }
})

const BOTH: Statuses = { 'org-a1': own('Acme'), 'org-b2': own('Birch') }

export const firstOrganisationTasks = shell({
  statuses: BOTH,
  interact: async () => {
    await openTasks()
    await text('Calibrate the gripper arm')
  }
})

export const secondOrganisationTasks = shell({
  statuses: BOTH,
  interact: async () => {
    await openTasks()
    await text('Calibrate the gripper arm')
    await selectOrg(BIRCH.name)
    await text('Pick the spring colour palette')
  }
})

/** The first organisation answers after the switch; its tasks must not appear. */
export const lateAnswerAfterSwitch = shell({
  statuses: BOTH,
  slow: 'org-a1',
  interact: async () => {
    await openTasks()
    await selectOrg(BIRCH.name)
    await text('Pick the spring colour palette')
    await new Promise((resolve) => setTimeout(resolve, 700))
    if (document.body.innerText.includes('Calibrate')) {
      throw new Error('Tasks of the previous organisation are shown')
    }
  }
})
