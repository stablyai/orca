import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PluginDeclaredSettingsSnapshot } from '../../../../shared/plugins/contributions/plugin-settings-values'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { QUIBO_FACTORY_PLUGIN_KEY } from '../factory-page/quibo-factory-view'
import { QuiboShell } from './QuiboShell'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

export const ORG: QuiboOrgSummary = {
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

export const SNAPSHOT: QuiboOrgSnapshot = {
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

export const FACTORY_SETTINGS: PluginDeclaredSettingsSnapshot = {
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

export const MINI_STATUS = createCompatibleRuntimeStatusResponse('mini')

export const pairedStore = (online: boolean): ComponentFixture['store'] => ({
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

const NO_BOTS: Readonly<Record<string, unknown>> = {
  'bots.list': { bots: [] },
  'bots.groups.list': { groups: [] }
}

export type OrgsAnswer = () => Promise<QuiboOrgSummary[]>

/** Answers only the calls these fixtures need; every other call fails like an unpaired client. */
export function stubShell(
  listOrgs: OrgsAnswer,
  snapshot = SNAPSHOT,
  health?: QuiboMachineHealth,
  /** More answers by method; a function gets the params. */
  extra: Readonly<Record<string, unknown>> = {},
  factorySettings = FACTORY_SETTINGS
): () => void {
  return () => {
    // The fixtures share this storage; the setup opens by itself only in its own.
    window.localStorage.setItem('quibo.onboarding', '{"seen":true,"progress":null}')
    const { runtime, runtimeEnvironments, plugins } = window.api
    const answer = async (
      method: string,
      params?: unknown
    ): Promise<RuntimeRpcResponse<unknown>> => {
      const given = extra[method] ?? NO_BOTS[method]
      const result =
        method === 'quibo.listOrgs'
          ? await listOrgs()
          : method === 'quibo.getOrgSnapshot'
            ? snapshot
            : method === 'quibo.getMachineHealth'
              ? health
              : typeof given === 'function'
                ? await given(params)
                : given
      return result === undefined
        ? {
            id: 'fixture',
            ok: false,
            error: { code: 'unavailable', message: 'Not in this fixture' }
          }
        : { id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } }
    }
    Object.assign(window.api, {
      runtime: {
        ...runtime,
        call: async (args: { method: string; params?: unknown }) => answer(args.method, args.params)
      },
      runtimeEnvironments: {
        ...runtimeEnvironments,
        call: async ({ method, params }: { method: string; params?: unknown }) =>
          method === 'status.get' ? MINI_STATUS : answer(method, params)
      },
      plugins: {
        ...plugins,
        statusBarState: async () => ({}),
        getSettings: async ({ pluginKey }: { pluginKey: string }) =>
          pluginKey === QUIBO_FACTORY_PLUGIN_KEY ? factorySettings : null
      }
    })
  }
}

export function shell(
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

export async function waitFor(selector: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const found = document.querySelector<HTMLElement>(selector)
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Nothing matched ${selector}`)
}

export const settled = async (): Promise<void> => {
  await waitFor('[data-workspace-shell-content]:not([aria-busy])')
}

export async function selectComputer(id: string): Promise<void> {
  ;(await waitFor('[data-testid="quibo-computer-switcher"]')).click()
  ;(await waitFor(`[data-testid="quibo-computer-option-${id}"]`)).click()
}

export const AT = '2026-01-01T00:00:00.000Z'
export const AGENT_TICKETS = [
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

export const agentSnapshot = (
  org: QuiboOrgSummary,
  tickets: typeof AGENT_TICKETS
): QuiboOrgSnapshot => ({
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

export const HEALTH: QuiboMachineHealth = {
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

export const fixtureTab = ({
  name,
  ...tab
}: Pick<TerminalTab, 'id' | 'worktreeId'> &
  Partial<TerminalTab> & { name: string | null }): TerminalTab => ({
  ptyId: `pty-${tab.id}`,
  title: 'claude',
  customTitle: name,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  ...tab
})

export const agentWorkspace = ({ id, number, title }: (typeof AGENT_TICKETS)[number]): Worktree => {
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

export const AGENT_STORE: ComponentFixture['store'] = {
  settings: getDefaultSettings('/home/fixture'),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  repos: [{ id: 'shop', path: '/work/shop', displayName: 'shop' } as Repo],
  worktreesByRepo: { shop: AGENT_TICKETS.map(agentWorkspace) }
}

/** For a list shown without the shell around it. */
export const CLOSED_DRAWER: QuiboTicketDrawer = {
  current: null,
  open: () => {},
  close: () => {},
  reload: () => {}
}

export const press = (testId: string) => async (): Promise<void> => {
  await settled()
  ;(await waitFor(`[data-testid="${testId}"]`)).click()
}
