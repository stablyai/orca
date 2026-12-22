import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PluginDeclaredSettingsSnapshot } from '../../../../shared/plugins/contributions/plugin-settings-values'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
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
function stubShell(listOrgs: OrgsAnswer): () => void {
  return () => {
    const { runtime, runtimeEnvironments, plugins } = window.api
    const answer = async (method: string): Promise<RuntimeRpcResponse<unknown>> => {
      const result =
        method === 'quibo.listOrgs'
          ? await listOrgs()
          : method === 'quibo.getOrgSnapshot'
            ? SNAPSHOT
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
