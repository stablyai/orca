import type { ComponentProps } from 'react'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { QuiboAgentsView } from './QuiboAgentsView'
import { fixtureTab, waitFor } from './quibo-shell.test-fixture'
import { QUIBO_SHELL_THEME_VARS, type QuiboMachineOverview } from './quibo-shell-types'

type ViewProps = ComponentProps<typeof QuiboAgentsView>

const org = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 1,
  runningAgentsCount: 1,
  error: null
}
const readings = {
  health: null,
  otherOrgSnapshots: [],
  claudeLimits: {
    fiveHourPercent: null,
    fiveHourReset: null,
    weeklyPercent: null,
    weeklyReset: null
  }
}
const at = '2026-01-01T00:00:00.000Z'
const ticketId = (number: number): string => `00000${number}-0000-4000-8000-000000000000`
const ticket = (number: number, title: string, status: string) => ({
  id: ticketId(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason: null,
  workflowName: 'feature',
  updatedAt: at
})
const fleet: QuiboMachineOverview[] = [
  {
    ...readings,
    computer: {
      id: 'local',
      label: 'Studio',
      subtitle: 'Local',
      target: { kind: 'local' },
      online: true,
      connection: 'connected',
      transport: 'local',
      isLocal: true,
      address: null
    },
    orgs: [],
    snapshot: null
  },
  {
    ...readings,
    computer: {
      id: 'laptop',
      label: 'Old laptop',
      subtitle: 'offline',
      target: { kind: 'environment', environmentId: 'laptop' },
      online: false,
      connection: 'offline',
      transport: 'lan',
      isLocal: false,
      address: null
    },
    orgs: [],
    snapshot: null
  },
  {
    ...readings,
    computer: {
      id: 'builder',
      label: 'Builder',
      subtitle: 'Connected',
      target: { kind: 'environment', environmentId: 'builder' },
      online: true,
      connection: 'connected',
      transport: 'tailnet',
      isLocal: false,
      address: null
    },
    orgs: [org],
    snapshot: {
      org,
      online: true,
      error: null,
      actorKind: 'person',
      notionConnected: false,
      notionDataSourceName: null,
      tickets: [
        ticket(101, 'Checkout page keeps the cart', 'running'),
        ticket(102, 'Retry failed payments', 'needs-owner'),
        ticket(104, 'Export invoices as CSV', 'waiting')
      ],
      approvals: [],
      claims: [
        {
          ticketId: ticketId(101),
          cardId: 'T-101',
          ticketTitle: 'Checkout page',
          machineId: 'builder',
          machineName: 'Builder',
          role: 'implementer',
          claimedAt: at,
          expiresAt: at,
          status: 'running'
        },
        {
          ticketId: ticketId(102),
          cardId: 'T-102',
          ticketTitle: 'Retry failed payments',
          machineId: 'builder',
          machineName: 'Builder',
          role: 'implementer',
          claimedAt: at,
          expiresAt: at,
          status: 'needs-owner'
        }
      ],
      machines: [],
      projects: [],
      syncedAt: at
    }
  }
]

const session = { projectPath: '/work/shop', recordedAt: at }
const cloudSessions: ViewProps['cloudSessions'] = {
  local: [],
  builder: [
    {
      ...session,
      id: 'session_01SampleWithPullRequest',
      ticket: 'T-104',
      status: 'open',
      branch: 'claude/invoice-export-a1b2c3',
      prNumber: 42
    },
    {
      ...session,
      id: 'session_01SampleWithoutPullRequest',
      ticket: 'T-105',
      status: 'unknown',
      branch: null,
      prNumber: null
    },
    {
      ...session,
      id: 'session_01SampleBranchOnly',
      ticket: 'Q-210',
      status: 'branch',
      branch: 'claude/search-index-d4e5f6',
      prNumber: null
    },
    {
      ...session,
      id: 'session_01SampleMerged',
      ticket: 'Q-198',
      status: 'merged',
      branch: 'claude/old-banner-a7b8c9',
      prNumber: 40
    }
  ]
}
const placedCloudSessions: ViewProps['placedCloudSessions'] = cloudSessions.builder.map(
  (entry) => ({
    computer: fleet[2].computer,
    session: entry,
    owner: entry.ticket === 'T-105' ? 'unknown' : 'org'
  })
)

const tab = (
  id: string,
  label: string,
  overrides: Partial<ViewProps['sessionTabs'][number]> = {}
): ViewProps['sessionTabs'][number] => ({
  id,
  label,
  subtitle: 'shop',
  active: false,
  live: true,
  agent: true,
  waiting: false,
  ticketSlug: null,
  ownFolder: false,
  computerId: 'builder',
  computerName: 'Builder',
  owner: 'org',
  ...overrides
})
const SESSIONS = [
  tab('s1', 'Checkout page keeps the cart', { active: true, ticketSlug: 'ticket-101-00000101' }),
  tab('s2', 'Docs cleanup', { subtitle: 'website', computerId: 'local', computerName: 'Studio' })
]
const ALL: ViewProps['activeComputer'] = {
  ...fleet[0].computer,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

const BOTS = [
  { id: 'release', name: 'Release Manager' },
  { id: 'docs', name: 'Docs Keeper', paused: true }
].map((bot): Bot => ({
  hostId: 'local',
  folder: bot.id,
  folderWorkspaceId: `fw-${bot.id}`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1,
  ...bot
}))
const HOMES = BOTS.map(
  (bot) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these fields
    ({
      id: bot.folderWorkspaceId,
      name: bot.name,
      folderPath: `/bots/${bot.id}`,
      projectGroupId: 'bots',
      isArchived: false
    }) as FolderWorkspace
)

const MEMORY = '# Memory\n\n- Releases ship on Tuesdays.\n- Release notes use plain words.\n'

const none = (): void => {}

function view(
  overrides: Partial<ViewProps> = {},
  options: { bots?: Bot[]; width?: number; interact?: ComponentFixture['interact'] } = {}
): ComponentFixture {
  const { bots = BOTS, width = 1100, interact } = options
  return defineFixture({
    width,
    interact,
    store: {
      settings: getDefaultSettings('/home/fixture'),
      folderWorkspaces: HOMES,
      activeWorktreeId: 's1'
    },
    setup: () => {
      stubBots(bots, { release: 'Prepares each release', docs: 'Keeps the guides current' })
      Reflect.set(window.api, 'fs', {
        ...window.api.fs,
        readFile: async ({ filePath }: { filePath: string }) => ({
          content: filePath.endsWith('MEMORY.md') ? MEMORY : 'Prepares each release.',
          isBinary: false
        })
      })
    },
    render: () => (
      <div className="dark flex h-[720px]" style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}>
        <QuiboAgentsView
          activeComputer={ALL}
          activeOrg={org}
          snapshot={null}
          fleet={fleet}
          sessionTabs={SESSIONS}
          standing={[]}
          onOpenStanding={none}
          cloudSessions={cloudSessions}
          placedCloudSessions={placedCloudSessions}
          cardTitles={['Q-210: Rebuild the search index']}
          runningAgentsCount={2}
          waitingAgentsCount={1}
          visible
          sessionOpen={false}
          onShowSession={none}
          onShowList={none}
          onOpenBotSettings={none}
          onOpenCloudSession={none}
          onTeleport={none}
          onSelectSession={none}
          onNewSession={none}
          onNavigate={none}
          terminalSlot={<div className="p-3 font-mono text-xs text-muted-foreground">$ claude</div>}
          {...overrides}
        />
      </div>
    )
  })
}

const expandTickets = async (): Promise<void> => {
  await waitFor('[data-testid="quibo-ticket-group"] button')
  for (const row of document.querySelectorAll<HTMLElement>(
    '[data-testid="quibo-ticket-group"] > button'
  )) {
    row.click()
  }
}

export const lists = view()
export const ticketsExpanded = view({}, { interact: expandTickets })
export const narrow = view({}, { width: 560, interact: expandTickets })

/** Its workspace runs a second agent, whose state must not show as the lead's. */
const LEAD_SESSION = tab('robots', 'robots', { subtitle: 'robots', ownFolder: true })
const leadView = (overrides: Partial<ViewProps> = {}): ComponentFixture => {
  const fixture = view({
    sessionTabs: [...SESSIONS, LEAD_SESSION],
    standing: [
      { key: 'lead:robots', role: 'lead', tabId: 'lead', chat: false, session: LEAD_SESSION }
    ],
    runningAgentsCount: 3,
    ...overrides
  })
  return {
    ...fixture,
    store: {
      ...fixture.store,
      tabsByWorktree: {
        robots: [
          fixtureTab({
            id: 'lead',
            worktreeId: 'robots',
            name: 'acme-lead',
            launchAgent: 'claude'
          }),
          fixtureTab({ id: 'other', worktreeId: 'robots', name: null, title: '⠋ codex' })
        ]
      },
      ptyIdsByTabId: { lead: ['pty-lead'], other: ['pty-other'] }
    }
  }
}
export const lead = leadView()
export const leadNarrow: ComponentFixture = { ...leadView(), width: 560 }
export const openSession = view({ sessionOpen: true }, { width: 1280 })
export const sessionsUnread = view({
  sessionsReadings: [
    { state: 'offline', computers: ['Old laptop'] },
    { state: 'loading', computers: ['Builder'] }
  ]
})
export const nothingYet = view(
  {
    activeComputer: fleet[0].computer,
    activeOrg: null,
    sessionTabs: [],
    fleet: fleet.slice(0, 1),
    placedCloudSessions: [],
    runningAgentsCount: 0,
    waitingAgentsCount: 0
  },
  { bots: [] }
)
export const engineOffline = view(
  {
    activeComputer: fleet[2].computer,
    sessionTabs: [],
    cloudSessions: {},
    placedCloudSessions: [],
    runningAgentsCount: 0,
    waitingAgentsCount: 0,
    snapshot: fleet[2].snapshot && { ...fleet[2].snapshot, online: false, claims: [], tickets: [] }
  },
  { bots: [] }
)
export const memory = view(
  {},
  {
    interact: async () => {
      ;(await waitFor('[aria-label="Memory of Release Manager"]')).click()
      await waitFor('[data-testid="quibo-bot-memory"]')
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  }
)
export const newBot = view(
  {},
  {
    bots: [],
    interact: async () => {
      ;(await waitFor('[data-testid="quibo-new-bot"]')).click()
      await waitFor('[data-bot-dialog-name]')
    }
  }
)
