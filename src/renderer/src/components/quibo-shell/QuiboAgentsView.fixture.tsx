import type { ComponentProps } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { QuiboAgentsView } from './QuiboAgentsView'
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
      tickets: [],
      approvals: [],
      claims: [
        {
          ticketId: 't1',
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
          ticketId: 't2',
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
  local: [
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
    }
  ],
  builder: [
    {
      ...session,
      id: 'session_01SampleBranchOnly',
      ticket: null,
      status: 'branch',
      branch: 'claude/search-index-d4e5f6',
      prNumber: null
    }
  ]
}

function Sample(): React.JSX.Element {
  return (
    <div className="dark flex h-[560px]" style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}>
      <QuiboAgentsView
        activeComputer={fleet[0].computer}
        activeOrg={org}
        snapshot={null}
        fleet={fleet}
        sessionTabs={[
          {
            id: 's1',
            label: 'Checkout tests',
            subtitle: 'shop',
            active: true,
            live: true,
            waiting: false,
            ticketSlug: null
          },
          {
            id: 's2',
            label: 'Docs cleanup',
            subtitle: 'website',
            active: false,
            live: true,
            waiting: false,
            ticketSlug: null
          },
          {
            id: 's3',
            label: 'Search by order number',
            subtitle: 'shop',
            active: false,
            live: true,
            waiting: true,
            ticketSlug: null
          }
        ]}
        cloudSessions={cloudSessions}
        onOpenCloudSession={() => {}}
        onTeleport={() => {}}
        onSelectSession={() => {}}
        onNewSession={() => {}}
        onNavigate={() => {}}
        terminalSlot={<div className="p-3 font-mono text-xs text-muted-foreground">$ claude</div>}
      />
    </div>
  )
}

export const localAndCloud = defineFixture({ width: 1280, render: () => <Sample /> })
