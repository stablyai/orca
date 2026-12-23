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
const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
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
export const studio: QuiboComputerOption = {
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
export const builder: QuiboComputerOption = {
  ...studio,
  id: 'builder',
  label: 'Builder',
  target: { kind: 'environment', environmentId: 'builder' },
  transport: 'tailnet',
  isLocal: false
}
export const allMachines: QuiboComputerOption = {
  ...studio,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

const WORKFLOWS = new Map([
  [102, 'bugfix'],
  [106, 'chore'],
  [104, 'release-notes']
])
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
  workflowName: WORKFLOWS.get(number) ?? 'feature',
  createdAt: number === 104 ? undefined : ago((number - 100) ** 3),
  updatedAt: at
})
export const tickets = [
  ticket(101, 'running', 'Checkout page keeps the cart after sign-in'),
  ticket(102, 'needs-owner', 'Retry failed payments', 'The agent asked which retry limit to use'),
  ticket(103, 'running', 'DEMO-31: Export invoices as CSV'),
  ticket(104, 'open', 'Add a dark theme to the receipts'),
  ticket(105, 'needs-approval', 'Search by order number', 'Spec waits for approval'),
  ticket(106, 'done', 'DEMO-28: Remove the old importer'),
  ticket(107, 'cancelled', 'Rewrite the footer')
]

export function snapshotWith(changes: Partial<QuiboOrgSnapshot>): QuiboOrgSnapshot {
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
    unread: [],
    syncedAt: at,
    ...changes
  }
}
export const seeded = snapshotWith({
  tickets,
  machines: [
    { id: 'm1', name: 'Studio', kind: 'computer', runAgents: true, lastSeenAt: at, online: true }
  ],
  claims: tickets
    .filter(({ number }) => [101, 102, 105].includes(number))
    .map(({ id, number, cardId, title, status }) => ({
      ticketId: id,
      cardId,
      ticketTitle: title,
      machineId: 'm1',
      machineName: 'Studio',
      role: number === 101 ? 'Builder' : null,
      claimedAt: number === 105 ? at : ago(number - 100),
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
      ciFirstPassed: null,
      reviewRounds: 2,
      mergedAt: at
    })
  ]
])
/** T-101 has changes asked for, T-108 no checks and no decision; T-104 never ran, the rest ran on Studio. */
const PULL_REQUESTS = new Map<number, QuiboEngineTicket['pullRequest']>([
  [101, { review: 'changes', checks: 4 }],
  [102, { review: 'pending', checks: 0 }],
  [108, { review: 'none', checks: 0 }]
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
export const seededWithFacts = snapshotWith({
  ...seeded,
  tickets: [...tickets.slice(0, -1), ticket(108, 'done', 'Show the delivery date in the cart')].map(
    (entry) => ({
      ...entry,
      body: BODIES.get(entry.number) ?? '',
      facts: FACTS.get(entry.number) ?? null,
      pullRequest: PULL_REQUESTS.get(entry.number) ?? null,
      lastRun: entry.number === 104 ? null : { machineId: 'm1', claimedAt: ago(2) }
    })
  )
})
export const offlineSnapshot = snapshotWith({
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
export const workingWorkspace: Worktree = {
  ...workspace,
  id: 'shop::101',
  path: '/work/quibo-ticket-101-00000101',
  branch: 'refs/heads/quibo/ticket-101-00000101',
  displayName: 'Checkout page keeps the cart after sign-in',
  lastActivityAt: Date.now() - 4 * 60_000,
  linkedPR: null,
  linkedWorkItem: null
}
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
      prNumber: 38,
      pullRequest: { ci: 'passing', review: 'approved', checks: null }
    }
  ]
}

export function seedReview(): void {
  const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(
    workspace,
    repo,
    useAppStore.getState().settings
  )
  useAppStore.setState({
    repos: [repo],
    hostedReviewCache: {
      [getWorktreeReviewCacheKeys(workingWorkspace, repo, useAppStore.getState().settings)
        .hostedReviewCacheKey]: { fetchedAt: Date.now(), linkedReviewHintKey: '', data: null },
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

export const overview = (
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

export function PipelineSample({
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
        worktreesByRepo={{ shop: [workspace, workingWorkspace] }}
        cloudSessions={cloudSessions}
        onOpenUrl={() => {}}
        onOpenWorkspace={() => {}}
        onOpenCloudSession={() => {}}
      />
    </div>
  )
}
