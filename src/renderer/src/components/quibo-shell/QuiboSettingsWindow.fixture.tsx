import { lazy, Suspense } from 'react'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import type {
  QuiboOrgDirectory,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboUsageReport
} from '../../../../shared/quibo/control-room-types'
import type { QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { QuiboAgentSecretSwitch } from '../../../../shared/quibo/agent-secret-switch'
import type { QuiboSecrets, QuiboSecretsReady } from '../../../../shared/quibo/organisation-secrets'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { appStoreActions } from '@/store/actions'
import { QuiboShell } from './QuiboShell'
import {
  AT,
  FACTORY_SETTINGS,
  HEALTH,
  ORG,
  SNAPSHOT,
  settled,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'
import type { QuiboOrgPageId } from './use-quibo-settings-window'

const Settings = lazy(() => import('@/components/settings/Settings'))

const ACME: QuiboOrgSummary = { ...ORG, stableId: 'org-a1' }

const ACME_SNAPSHOT: QuiboOrgSnapshot = {
  ...SNAPSHOT,
  org: ACME,
  unread: [],
  projects: [
    {
      id: 'shop',
      name: 'shop',
      branch: null,
      liveSessions: 0,
      repo: { remote: 'git.acme.example/acme/shop', path: null }
    },
    { id: 'warehouse', name: 'warehouse', branch: null, liveSessions: 0 }
  ],
  machines: [
    {
      id: 'studio',
      name: 'studio',
      online: true,
      runAgents: true,
      maxConcurrent: 2,
      lastSeenAt: AT
    },
    {
      id: 'attic',
      name: 'attic',
      online: false,
      runAgents: false,
      maxConcurrent: 1,
      lastSeenAt: AT
    },
    {
      id: 'travel',
      name: 'travel',
      online: false,
      runAgents: false,
      lastSeenAt: null,
      neverConnected: true
    }
  ]
}

const DIRECTORY: QuiboOrgDirectory = {
  status: 'ready',
  identity: { name: 'Ada Sample', kind: 'person', role: 'owner' },
  members: [
    { id: 'm-1', name: 'Ada Sample', role: 'owner' },
    { id: 'm-2', name: 'Build runner', role: 'cloud-runner' }
  ],
  workflows: [
    {
      name: 'feature',
      steps: [
        { name: 'plan', needsApproval: true },
        { name: 'implement' },
        { name: 'test', kind: 'check' },
        { name: 'review' }
      ]
    },
    { name: 'release', disabled: true, steps: [{ name: 'ship', kind: 'person' }] }
  ]
}

const WEEK = {
  key: '2025-12-29',
  sessions: 14,
  unknownSessions: 1,
  cost: 23.4,
  tokens: { input: 420_000, output: 96_000, cacheRead: 5_100_000, cacheWrite: 640_000 }
}
const USAGE: QuiboUsageReport = {
  status: 'ready',
  currency: 'USD',
  ticket: [],
  agent: [],
  model: [],
  week: [WEEK]
}

const ACCOUNTS = {
  claude: {
    accounts: [{ id: 'c1', email: 'ada@acme.example' }],
    activeAccountId: 'c1'
  },
  codex: { accounts: [], activeAccountId: null }
}

const SECRETS: QuiboSecretsReady = {
  status: 'ready',
  canSeal: true,
  organisation: [
    { name: 'ERROR_TRACKER_DSN', updatedAt: 1 },
    { name: 'PACKAGE_REGISTRY_TOKEN', updatedAt: 1 }
  ],
  app: null,
  guarded: false,
  deliveryIncomplete: false
}

const RUN_AGENTS_OFF = { status: 'ready', enabled: false, finishing: 0 }

const SAVED = [
  { name: ACME.name, engineUrl: ACME.engineUrl, engineTokenFile: '/home/fixture/acme.token' }
]

type Options = {
  orgs?: QuiboOrgSummary[]
  directory?: QuiboOrgDirectory
  saved?: boolean
  /** Null leaves the read unanswered. */
  autoStart?: QuiboAutoStart | null
  actorRole?: string
  secrets?: QuiboSecrets
  agentSecrets?: QuiboAgentSecretSwitch
  width?: number
}

function settingsWindow(
  interact: ComponentFixture['interact'],
  {
    orgs = [ACME],
    directory = DIRECTORY,
    saved = true,
    autoStart = { status: 'ready', enabled: false },
    actorRole = 'owner',
    secrets: keptSecrets = SECRETS,
    agentSecrets = { status: 'ready', enabled: false },
    width = 1280
  }: Options = {}
): ComponentFixture {
  return defineFixture({
    width,
    store: { settings: getDefaultSettings('/home/fixture') },
    setup: () => {
      const { speech } = window.api
      Object.assign(window.api, { speech: { ...speech, getModelStates: async () => [] } })
      stubShell(
        async () => orgs,
        { ...ACME_SNAPSHOT, org: orgs[0], actorKind: 'person', actorRole },
        HEALTH,
        {
          'quibo.getOrgDirectory': directory,
          'quibo.getAutoStart': autoStart ?? new Promise(() => {}),
          'quibo.getRunAgents': RUN_AGENTS_OFF,
          'quibo.setRunAgents': {
            ...RUN_AGENTS_OFF,
            problem: 'That is not the password of this computer’s user. Nothing changed.'
          },
          'quibo.getUsage': USAGE,
          'quibo.listSecrets': keptSecrets,
          'quibo.getAgentSecretSwitch': agentSecrets,
          'accounts.list': ACCOUNTS,
          'notion.status': { connected: false, workspace: null, scope: 'own' }
        },
        {
          ...FACTORY_SETTINGS,
          values: { ...FACTORY_SETTINGS.values, organisations: saved ? JSON.stringify(SAVED) : '' }
        }
      )()
    },
    interact,
    render: () => (
      <div className="flex h-[800px]">
        <ConfirmationDialogProvider>
          <QuiboShell
            renderTerminalSlot={() => null}
            automationsSlot={null}
            settingsSlot={
              <Suspense>
                <Settings />
              </Suspense>
            }
          />
        </ConfirmationDialogProvider>
      </div>
    )
  })
}

async function openMenuItem(label: string): Promise<void> {
  await settled()
  const trigger = await waitFor('[data-testid="quibo-org-menu"]')
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await waitFor('[role="menu"]')
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.innerText.trim() === label
  )
  if (!item) {
    throw new Error(`No menu item ${label}`)
  }
  item.click()
  await waitFor('[data-testid="quibo-settings-window"]')
}

const openPage =
  (page: QuiboOrgPageId, ready = '[data-testid="quibo-org-page"] [data-settings-row]') =>
  async (): Promise<void> => {
    await openMenuItem('Org settings')
    ;(await waitFor(`[data-testid="quibo-org-page-${page}"]`)).click()
    await waitFor(`[data-testid="quibo-org-page-${page}"][aria-current="page"]`)
    await waitFor(ready)
  }

export const overHome = settingsWindow(async () => {
  await openMenuItem('Org settings')
  await waitFor('[data-settings-sidebar] [data-testid="quibo-org-page-members"]')
})
export const integrations = settingsWindow(
  openPage('integrations', '[data-testid="quibo-org-page"] input')
)
export const remoteHosts = settingsWindow(
  openPage('remote-hosts', '[data-testid="quibo-org-host"] .grid')
)
export const budgets = settingsWindow(openPage('budgets', '[data-testid="quibo-costs-totals"]'))
export const workflows = settingsWindow(openPage('workflows'))
export const members = settingsWindow(openPage('members'))
export const signOut = settingsWindow(async () => {
  await openMenuItem('Org settings')
  ;(await waitFor('[data-testid="quibo-sign-out"]')).click()
  await waitFor('[data-testid="quibo-sign-out-dialog"]')
})
export const signOutFromMenu = settingsWindow(async () => {
  await settled()
  const trigger = await waitFor('[data-testid="quibo-personal-menu"]')
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await waitFor('[data-testid="quibo-personal-sign-out"]')
})
export const secrets = settingsWindow(openPage('secrets'))
export const secretsAdd = settingsWindow(async () => {
  await openPage('secrets')()
  ;(await waitFor('[data-testid="quibo-secret-add"]')).click()
  await waitFor('[data-testid="quibo-secret-form"]')
})
export const secretsGuarded = settingsWindow(openPage('secrets'), {
  secrets: { ...SECRETS, guarded: true },
  agentSecrets: { status: 'ready', enabled: true }
})
export const secretsGuardRefused = settingsWindow(openPage('secrets'), {
  agentSecrets: {
    status: 'ready',
    enabled: false,
    problem: 'Save GITHUB_TOKEN in the organisation’s secrets first.'
  },
  width: 900
})
export const secretsCannotSeal = settingsWindow(openPage('secrets'), {
  secrets: { ...SECRETS, canSeal: false, organisation: [] }
})
export const secretsNoOrganisation = settingsWindow(openPage('secrets'), {
  secrets: { status: 'refused', reason: 'no-organisation' }
})

const NOT_SHARED: QuiboOrgDirectory = { ...DIRECTORY, members: null, workflows: null }
export const membersNotShared = settingsWindow(
  openPage('members', '[data-testid="quibo-org-page"] [role="status"]'),
  { directory: NOT_SHARED }
)
export const workflowsNeedUpdate = settingsWindow(
  openPage('workflows', '[data-testid="quibo-org-page"] [role="status"]'),
  { directory: { status: 'needs-update' } }
)

const search = (query: string) => async (): Promise<void> => {
  await openPage('overview')()
  appStoreActions.setSettingsSearchQuery(query)
  await waitFor('[data-settings-sidebar] input:not([value=""])')
}
export const searchBoth = settingsWindow(search('integrations'))
export const searchOnlyOrganisation = settingsWindow(search('people'))

const showAutoStart = (autoStart: QuiboAutoStart | null, actorRole = 'owner'): ComponentFixture =>
  settingsWindow(openPage('overview', '[data-testid="quibo-auto-start"]'), { autoStart, actorRole })
export const autoStartOff = showAutoStart({ status: 'ready', enabled: false })
export const autoStartOn = showAutoStart({ status: 'ready', enabled: true })
export const autoStartViewer = showAutoStart({ status: 'ready', enabled: false }, 'viewer')
export const autoStartLoading = showAutoStart(null)
export const autoStartFailed = showAutoStart({
  status: 'unavailable',
  error: 'Could not reach this organisation engine right now.'
})
export const autoStartOlderEngine = showAutoStart({ status: 'needs-update', part: 'engine' })

/** An older Quibo on the computer, an engine that is away and nothing saved here. */
export const olderComputer = settingsWindow(openPage('overview'), {
  directory: { status: 'needs-update' },
  autoStart: { status: 'needs-update', part: 'computer' },
  saved: false
})
export const engineOffline = settingsWindow(openPage('budgets', '[role="status"]'), {
  orgs: [{ ...ACME, online: false, error: 'The engine did not answer.' }]
})

export const appSettings = settingsWindow(async () => {
  await settled()
  appStoreActions.openSettingsPage()
  await waitFor('[data-testid="settings-page-general"][aria-current="page"]')
})

const RUN_AGENTS_SWITCH = '[data-testid="quibo-run-agents"] [role="switch"]'
export const runAgentsPassword = settingsWindow(async () => {
  await openPage('overview', RUN_AGENTS_SWITCH)()
  ;(await waitFor(RUN_AGENTS_SWITCH)).click()
  const input = await waitFor('[data-testid="quibo-run-agents-password"] input')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'example')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await settled()
  ;(await waitFor('[data-testid="quibo-run-agents-password"] [type="submit"]')).click()
  await waitFor('[data-testid="quibo-run-agents-password"] [role="alert"]')
})
