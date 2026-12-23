import type React from 'react'
import { useAppStore } from '@/store'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboTicketFacts
} from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getWorktreeReviewCacheKeys } from '../sidebar/workspace-card/review/worktree-card-pr-derivation'
import { QuiboFactoryView, type QuiboFactoryViewProps } from './QuiboFactoryView'
import { CLOSED_DRAWER } from './quibo-shell.test-fixture'
import { QuiboSidebar } from './QuiboSidebar'
import {
  QUIBO_SHELL_THEME_VARS,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { collectQuiboWorkItems } from './quibo-work-items'

const at = '2026-01-01T00:00:00.000Z'
const org: QuiboOrgSummary = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 5,
  runningAgentsCount: 1,
  error: null
}
const studio: QuiboComputerOption = {
  id: 'local',
  label: 'Studio',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null
}
const builder: QuiboComputerOption = {
  ...studio,
  id: 'builder',
  label: 'Builder',
  target: { kind: 'environment', environmentId: 'builder' },
  transport: 'tailnet',
  isLocal: false
}
const allMachines: QuiboComputerOption = {
  ...studio,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

const uuid = (number: number): string => `00000${number}-0000-4000-8000-000000000000`
const ticket = (
  number: number,
  status: string,
  title: string,
  reason: string | null = null
): QuiboEngineTicket => ({
  id: uuid(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason,
  workflowName: 'feature',
  updatedAt: at
})
const tickets = [
  ticket(101, 'running', 'Checkout page keeps the cart after sign-in'),
  ticket(102, 'needs-owner', 'Retry failed payments', 'The agent asked which retry limit to use'),
  ticket(103, 'running', 'DEMO-31: Export invoices as CSV'),
  ticket(104, 'open', 'Add a dark theme to the receipts'),
  ticket(105, 'needs-approval', 'Search by order number', 'Spec waits for approval'),
  ticket(106, 'done', 'DEMO-28: Remove the old importer'),
  ticket(107, 'cancelled', 'Rewrite the footer')
]

function snapshotWith(changes: Partial<QuiboOrgSnapshot>): QuiboOrgSnapshot {
  return {
    org,
    online: true,
    error: null,
    actorKind: 'person',
    notionConnected: false,
    notionDataSourceName: null,
    tickets: [],
    approvals: [],
    claims: [],
    machines: [],
    projects: [],
    syncedAt: at,
    ...changes
  }
}
const seeded = snapshotWith({
  tickets,
  machines: [
    { id: 'm1', name: 'Studio', kind: 'computer', runAgents: true, lastSeenAt: at, online: true }
  ],
  claims: tickets
    .filter(({ number }) => [101, 102, 105].includes(number))
    .map(({ id, cardId, title, status }) => ({
      ticketId: id,
      cardId,
      ticketTitle: title,
      machineId: 'm1',
      machineName: 'Studio',
      role: null,
      claimedAt: at,
      expiresAt: at,
      status
    }))
})
const facts = (changes: Partial<QuiboTicketFacts>): QuiboTicketFacts => ({
  sourceUrl: null,
  branch: null,
  prNumber: null,
  prUrl: null,
  prState: null,
  ciState: null,
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: null,
  reviewRounds: null,
  mergedAt: null,
  revertedBy: null,
  checkedAt: at,
  ...changes
})
const run = 'https://github.com/acme/shop/actions/runs'
/** T-101 and T-102 open with a preview, T-108 merged, T-104 with only a source link, T-105 with no PR. */
const FACTS = new Map([
  [
    101,
    facts({
      sourceUrl: 'https://example.com/cards/101',
      branch: 'quibo/ticket-101-00000101',
      prNumber: 40,
      prUrl: 'https://github.com/acme/shop/pull/40',
      prState: 'open',
      ciState: 'failing',
      ciUrl: `${run}/501`,
      previewUrl: 'https://shop-pr-40.example.com',
      ciFirstPassed: false,
      reviewRounds: 1
    })
  ],
  [
    102,
    facts({
      prNumber: 41,
      prUrl: 'https://github.com/acme/shop/pull/41',
      prState: 'open',
      previewUrl: 'https://shop-pr-41.example.com'
    })
  ],
  [104, facts({ sourceUrl: 'https://example.com/cards/104', checkedAt: null })],
  [105, facts({ branch: 'quibo/ticket-105-00000105' })],
  [
    108,
    facts({
      branch: 'quibo/ticket-108-00000108',
      prNumber: 36,
      prUrl: 'https://github.com/acme/shop/pull/36',
      prState: 'merged',
      ciState: 'passing',
      ciUrl: `${run}/488`,
      ciFirstPassed: true,
      reviewRounds: 2,
      mergedAt: at
    })
  ]
])
/** T-101, T-102 and T-108 name a file, T-103 its card, T-105 a link; T-104's spec is only words. */
const BODIES = new Map([
  [101, 'Keep the cart.\n\n**Spec:** `docs/specs/cart.md`'],
  [102, 'Spec: docs/specs/payment-retries.md'],
  [103, 'Card: https://www.notion.so/Export-invoices-0123456789abcdef'],
  [104, 'Spec: ask Finance'],
  [105, 'Design doc: https://example.com/designs/order-search'],
  [108, 'Spec: docs/specs/delivery-date.md']
])
const seededWithFacts = snapshotWith({
  ...seeded,
  tickets: [...tickets.slice(0, -1), ticket(108, 'done', 'Show the delivery date in the cart')].map(
    (entry) => ({
      ...entry,
      body: BODIES.get(entry.number) ?? '',
      facts: FACTS.get(entry.number) ?? null
    })
  )
})
const offlineSnapshot = snapshotWith({
  org: { ...org, online: false },
  online: false,
  error: 'Could not reach this organisation engine right now.'
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only these fields
const repo = { id: 'shop', path: '/work/shop', displayName: 'shop' } as Repo
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only these fields
const workspace = {
  id: 'shop::102',
  repoId: 'shop',
  path: '/work/quibo-ticket-102-00000102',
  branch: 'refs/heads/quibo/ticket-102-00000102',
  head: 'abc',
  displayName: 'Retry failed payments',
  isArchived: false,
  lastActivityAt: 1,
  linkedPR: 41,
  linkedWorkItem: {
    type: 'issue',
    number: 12,
    title: 'Retry failed payments',
    url: 'https://github.com/acme/shop/issues/12'
  }
} as Worktree
const cloud = { projectPath: '/work/shop', repo: 'acme/shop', recordedAt: at }
const cloudSessions: QuiboFactoryViewProps['cloudSessions'] = {
  local: [
    {
      ...cloud,
      id: 'session_01SampleOpen',
      ticket: 'DEMO-31',
      status: 'open',
      branch: 'claude/invoice-export-a1b2c3',
      prNumber: 42
    },
    {
      ...cloud,
      id: 'session_01SampleMerged',
      ticket: 'DEMO-28',
      status: 'merged',
      branch: 'claude/remove-importer-d4e5f6',
      prNumber: 38
    }
  ]
}

function seedReview(): void {
  const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(
    workspace,
    repo,
    useAppStore.getState().settings
  )
  useAppStore.setState({
    repos: [repo],
    hostedReviewCache: {
      [hostedReviewCacheKey]: {
        fetchedAt: Date.now(),
        linkedReviewHintKey: 'github:41',
        data: {
          provider: 'github',
          number: 41,
          title: 'Retry failed payments',
          state: 'open',
          url: 'https://github.com/acme/shop/pull/41',
          status: 'failure',
          reviewDecision: 'CHANGES_REQUESTED',
          updatedAt: at,
          mergeable: 'MERGEABLE'
        }
      }
    }
  })
}

const overview = (
  computer: QuiboComputerOption,
  snapshot: QuiboOrgSnapshot | null
): QuiboMachineOverview => ({
  computer,
  health: null,
  orgs: [snapshot?.org ?? org],
  snapshot,
  otherOrgSnapshots: [],
  claudeLimits: {
    fiveHourPercent: null,
    fiveHourReset: null,
    weeklyPercent: null,
    weeklyReset: null
  }
})

function Sample({
  computer = studio,
  snapshot,
  fleet: givenFleet
}: {
  computer?: QuiboComputerOption
  snapshot: QuiboOrgSnapshot | null
  fleet?: QuiboMachineOverview[]
}): React.JSX.Element {
  const fleet = givenFleet ?? [overview(studio, snapshot)]
  const activeOrg = snapshot?.org ?? org
  const workItems = collectQuiboWorkItems({
    allMachines: Boolean(computer.isAllMachines),
    fleet,
    loaded: snapshot && { snapshot, computerId: 'local' },
    physicalComputers: [studio, builder]
  })
  return (
    <div className="dark flex h-[600px]" style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}>
      <QuiboSidebar
        activeOrg={activeOrg}
        header={{
          orgs: [activeOrg],
          notionConnected: false,
          appCount: 0,
          onSelectOrg: () => {},
          onOpenSettings: () => {},
          onOpenApps: () => {},
          onOpenOrgPage: () => {}
        }}
        section="factory"
        onSelectSection={() => {}}
        onOpenAccounts={() => {}}
        health={null}
        healthChecking={false}
        lastSyncedAt={null}
        runningSessionsCount={0}
        openTasksCount={0}
      />
      <QuiboFactoryView
        drawer={CLOSED_DRAWER}
        state={{
          activeComputer: computer,
          snapshot,
          fleet,
          workItems,
          orgsLoading: false,
          refreshAll: async () => {}
        }}
        activeOrg={activeOrg}
        repos={[repo]}
        worktreesByRepo={{ shop: [workspace] }}
        cloudSessions={cloudSessions}
        onOpenUrl={() => {}}
        onOpenWorkspace={() => {}}
        onOpenCloudSession={() => {}}
      />
    </div>
  )
}

/** T-101 and T-102 local, with T-102 and T-105 waiting for a person, T-103 and T-106 cloud, the rest with no known agent. */
export const rows = defineFixture({
  width: 1240,
  setup: seedReview,
  render: () => <Sample snapshot={seeded} />
})
/** The same engine once it records pull request facts, with a finished ticket in place of T-107. */
export const rowsWithFacts = defineFixture({
  width: 1240,
  setup: seedReview,
  render: () => <Sample snapshot={seededWithFacts} />
})
export const empty = defineFixture({
  width: 1240,
  render: () => <Sample snapshot={snapshotWith({})} />
})
export const engineOffline = defineFixture({
  width: 1240,
  render: () => <Sample snapshot={offlineSnapshot} />
})
export const loading = defineFixture({
  width: 1240,
  render: () => <Sample snapshot={null} />,
  interact: async (frame) => {
    while (!frame.textContent?.includes('Loading tickets')) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})
export const severalComputers = defineFixture({
  width: 1240,
  setup: seedReview,
  render: () => (
    <Sample
      computer={allMachines}
      snapshot={seeded}
      fleet={[overview(studio, seeded), overview(builder, offlineSnapshot)]}
    />
  )
})
