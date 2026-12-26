import React from 'react'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { lineageChildRef } from '../../../../../../shared/sidebar-list/sections/row-builders'
import * as rows from '../../worktree-list/rows/indentation'
import {
  FIXTURE_REPO,
  MINUTE,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { getWorkspaceReferenceRequest } from '@/lib/workspace/references/workspace-reference-details'
import { getWorktreeReviewCacheKeys } from '../review/worktree-card-pr-derivation'

// Title-line icons (link, automation, PR count) must share one right-aligned column at every
// depth and title length, beside the time.
const now = Date.now()
const SEEDS: WorkspaceSeed[] = [
  { id: 'ti-parent', name: 'tidy-settings-layout', agents: [], lastActivityMinutesAgo: 9 },
  { id: 'ti-child', name: 'sample-child-workspace', agents: [], lastActivityMinutesAgo: 9 },
  { id: 'ti-grandchild', name: 'every-icon-at-depth-two', agents: [], lastActivityMinutesAgo: 9 },
  { id: 'ti-detached', name: 'detached-review', agents: [], lastActivityMinutesAgo: 9 },
  {
    id: 'ti-long',
    name: 'nightly-dependency-audit-for-every-sample-package',
    agents: [],
    lastActivityMinutesAgo: 12
  },
  { id: 'ti-prs', name: 'compare-two-plans', agents: [], lastActivityMinutesAgo: 16 },
  ...Array.from({ length: 6 }, (_, i) => ({
    id: `ti-prs-child-${i}`,
    name: `sample-task-${i + 1}`,
    agents: [],
    lastActivityMinutesAgo: 600 + i * 60
  })),
  { id: 'ti-mixed-3', name: 'three-mixed-reviews', agents: [], lastActivityMinutesAgo: 21 },
  {
    id: 'ti-mixed-many',
    name: 'many-reviews-with-a-very-long-workspace-name',
    agents: [],
    lastActivityMinutesAgo: 25
  },
  { id: 'ti-plain', name: 'short', agents: [], lastActivityMinutesAgo: 14 * 60 },
  // Status pills widen the time slot, so these rows' icons sit just left of the pill instead.
  {
    id: 'ti-needs',
    name: 'needs-an-answer',
    agents: [{ agentType: 'codex', state: 'blocked', minutesAgo: 2, prompt: 'Pick a plan' }],
    lastActivityMinutesAgo: 2
  },
  {
    id: 'ti-failed',
    name: 'failed-run',
    agents: [
      {
        agentType: 'claude',
        state: 'done',
        minutesAgo: 5,
        failed: true,
        prompt: 'Run the suite',
        message: 'Usage limit reached'
      }
    ],
    lastActivityMinutesAgo: 5
  },
  { id: 'ti-offline', name: 'remote-host-work', agents: [], lastActivityMinutesAgo: 30 },
  { id: 'ti-quiet', name: 'no-status-pill', agents: [], lastActivityMinutesAgo: 9 },
  { id: 'ti-pr-selected', name: 'selected-failing-pr', agents: [], lastActivityMinutesAgo: 4 },
  {
    id: 'ti-pr-active-stateless',
    name: 'active-stateless-pr',
    agents: [],
    lastActivityMinutesAgo: 5
  },
  { id: 'ti-pr-passing', name: 'resting-passing-pr', agents: [], lastActivityMinutesAgo: 6 },
  { id: 'ti-pr-cancelled', name: 'resting-cancelled-pr', agents: [], lastActivityMinutesAgo: 8 },
  { id: 'ti-pr-draft', name: 'resting-draft-pr', agents: [], lastActivityMinutesAgo: 10 },
  { id: 'ti-pr-merged', name: 'resting-merged-pr', agents: [], lastActivityMinutesAgo: 12 },
  { id: 'ti-pr-closed', name: 'resting-closed-pr', agents: [], lastActivityMinutesAgo: 14 },
  { id: 'ti-pr-stateless', name: 'resting-stateless-pr', agents: [], lastActivityMinutesAgo: 16 },
  { id: 'ti-newer-pr', name: 'second-pr-on-branch', agents: [], lastActivityMinutesAgo: 4 }
]
// A remote identity lets linked reviews resolve their seeded statuses.
const REPO = {
  ...FIXTURE_REPO,
  gitRemoteIdentity: {
    canonicalKey: 'github.com/example/sample',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/example/sample.git'
  }
}
// No saved SSH state reads as disconnected, which draws the offline label.
const OFFLINE_REPO = { ...REPO, id: 'repo-remote', connectionId: 'ssh-sample-host' }
const CHILD_IDS = SEEDS.filter((seed) => seed.id.startsWith('ti-prs-child-')).map((s) => s.id)

const pr = (number: number) => ({
  provider: 'github' as const,
  type: 'pr' as const,
  number,
  url: `https://github.com/example/sample/pull/${number}`
})

const automationProvenance: Worktree['automationProvenance'] = {
  kind: 'created-by-automation',
  automationId: 'sample-automation',
  automationNameSnapshot: 'Nightly audit',
  automationRunId: 'sample-run',
  automationRunTitleSnapshot: 'Nightly audit',
  createdAt: now - 12 * MINUTE,
  executionTargetType: 'local',
  executionTargetId: 'local',
  projectId: FIXTURE_REPO.id
}

function decorate(worktree: Worktree): Worktree {
  switch (worktree.id) {
    case 'ti-parent':
    case 'ti-child':
    case 'ti-needs':
    case 'ti-quiet':
      return { ...worktree, linkedItems: [pr(101)] }
    case 'ti-failed':
      return { ...worktree, automationProvenance }
    case 'ti-offline':
      return { ...worktree, repoId: OFFLINE_REPO.id, linkedItems: [pr(501), pr(502)] }
    case 'ti-grandchild':
      return { ...worktree, linkedItems: [pr(301), pr(302)], automationProvenance }
    // Detached HEAD shows as an inline identity icon on the title line alongside trailing icons.
    case 'ti-detached':
      return { ...worktree, branch: '', head: 'f00dcafe1234', linkedItems: [pr(401)] }
    case 'ti-long':
      return { ...worktree, automationProvenance }
    // The earlier PR stays stored after it merged; the branch now has a newer open one.
    case 'ti-newer-pr':
      return { ...worktree, linkedItems: [pr(811)] }
    case 'ti-prs':
      return { ...worktree, linkedItems: [pr(201), pr(202)] }
    case 'ti-mixed-3':
      return { ...worktree, linkedItems: [pr(601), pr(602), pr(603)] }
    case 'ti-mixed-many':
      return {
        ...worktree,
        linkedItems: Array.from({ length: 24 }, (_, i) => pr(701 + i))
      }
    case 'ti-pr-selected':
      return { ...worktree, branch: 'feat/selected-failing', linkedPR: 801 }
    case 'ti-pr-active-stateless':
      return { ...worktree, branch: 'feat/active-stateless', linkedPR: 808 }
    case 'ti-pr-passing':
      return { ...worktree, branch: 'feat/resting-passing', linkedPR: 802 }
    case 'ti-pr-cancelled':
      return { ...worktree, branch: 'feat/resting-cancelled', linkedPR: 803 }
    case 'ti-pr-draft':
      return { ...worktree, branch: 'feat/resting-draft', linkedPR: 804 }
    case 'ti-pr-merged':
      return { ...worktree, branch: 'feat/resting-merged', linkedPR: 805 }
    case 'ti-pr-closed':
      return { ...worktree, branch: 'feat/resting-closed', linkedPR: 806 }
    case 'ti-pr-stateless':
      return { ...worktree, branch: 'feat/resting-stateless', linkedPR: 807 }
    default:
      return worktree
  }
}

const worktrees = new Map(SEEDS.map((seed) => [seed.id, decorate(makeWorktree(seed, now))]))

type ReviewSeed = Pick<HostedReviewInfo, 'state' | 'status' | 'checksSummary'>
const MERGED: ReviewSeed = { state: 'merged', status: 'success' }
const FAILING: ReviewSeed = { state: 'open', status: 'failure' }
const RUNNING: ReviewSeed = { state: 'open', status: 'pending' }
const PASSING: ReviewSeed = { state: 'open', status: 'success' }
const CANCELLED: ReviewSeed = {
  state: 'open',
  status: 'failure',
  checksSummary: {
    state: 'failure',
    total: 2,
    passed: 1,
    failed: 1,
    pending: 0,
    neutral: 0,
    cancelled: 1
  }
}
const CLOSED: ReviewSeed = { state: 'closed', status: 'neutral' }
const DRAFT: ReviewSeed = { state: 'draft', status: 'success' }
const REVIEW_STATES: Record<number, ReviewSeed> = {
  201: MERGED,
  202: FAILING,
  301: PASSING,
  302: RUNNING,
  501: MERGED,
  502: CLOSED,
  601: MERGED,
  602: FAILING,
  603: PASSING,
  801: FAILING,
  802: PASSING,
  803: CANCELLED,
  804: DRAFT,
  805: MERGED,
  806: CLOSED,
  811: MERGED,
  ...Object.fromEntries(
    Array.from({ length: 24 }, (_, i) => [
      701 + i,
      [FAILING, RUNNING, PASSING, DRAFT, MERGED, MERGED, CLOSED, PASSING, MERGED, CLOSED][i % 10]
    ])
  )
}

// Linked-review reads resolve from this cache, so each card shows real per-review statuses.
function seedReviewStates(): void {
  const settings = useAppStore.getState().settings
  const cache: Record<string, { data: HostedReviewInfo; fetchedAt: number }> = {}
  for (const worktree of worktrees.values()) {
    const repo = worktree.repoId === OFFLINE_REPO.id ? OFFLINE_REPO : REPO
    if (worktree.linkedPR !== null && worktree.branch) {
      const state = REVIEW_STATES[worktree.linkedPR]
      const hostedReviewCacheKey = getHostedReviewCacheKey(
        repo.path,
        worktree.branch,
        settings,
        repo.id,
        repo.connectionId,
        repo.executionHostId,
        true
      )
      if (state && hostedReviewCacheKey) {
        cache[hostedReviewCacheKey] = {
          fetchedAt: now,
          data: {
            provider: 'github',
            number: worktree.linkedPR,
            title: `Sample change ${worktree.linkedPR}`,
            url: `https://github.com/example/sample/pull/${worktree.linkedPR}`,
            updatedAt: new Date(now).toISOString(),
            mergeable: 'MERGEABLE',
            ...state
          }
        }
      }
    }
    for (const item of worktree.linkedItems ?? []) {
      const state = REVIEW_STATES[item.number]
      if (!state || item.type === 'issue') {
        continue
      }
      cache[getWorkspaceReferenceRequest(item, worktree, repo).key] = {
        fetchedAt: now,
        data: {
          provider: 'github',
          number: item.number,
          title: `Sample change ${item.number} with a long descriptive title`,
          url: item.url ?? '',
          updatedAt: new Date(now).toISOString(),
          mergeable: 'MERGEABLE',
          ...state
        }
      }
    }
  }
  useAppStore.setState((s) => ({ hostedReviewCache: { ...s.hostedReviewCache, ...cache } }))
}

// The card's own branch lookup found the newer PR.
function seedBranchReview(): void {
  const worktree = worktrees.get('ti-newer-pr')!
  const settings = useAppStore.getState().settings
  const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(worktree, REPO, settings)
  const url = 'https://github.com/example/sample/pull/812'
  const data: HostedReviewInfo = {
    provider: 'github',
    number: 812,
    title: 'Sample change 812',
    url,
    updatedAt: new Date(now).toISOString(),
    mergeable: 'MERGEABLE',
    ...PASSING
  }
  const entry = { fetchedAt: now, branchLookupGitHubPRNumber: 812, data }
  useAppStore.setState((s) => ({
    hostedReviewCache: { ...s.hostedReviewCache, [hostedReviewCacheKey]: entry }
  }))
}

function Card({
  id,
  isActive = false,
  nested = false,
  descendantIds,
  collapsed = false,
  children
}: {
  id: string
  isActive?: boolean
  nested?: boolean
  descendantIds?: readonly string[]
  collapsed?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const worktree = worktrees.get(id)!
  const childCount = collapsed ? (descendantIds?.length ?? 0) : React.Children.count(children)
  return (
    <WorktreeCard
      worktree={worktree}
      repo={worktree.repoId === OFFLINE_REPO.id ? OFFLINE_REPO : REPO}
      hideRepoBadge
      isActive={isActive}
      // Grouped-by-project geometry: one tree step plus the project inset.
      contentIndent={nested ? 0 : 20}
      flushSurface
      nativeDragEnabled={false}
      lineageChildCount={childCount}
      lineageCollapsed={collapsed}
      lineageDescendantIdentities={descendantIds?.map((d) =>
        composeWorktreeHostIdentity(worktrees.get(d)?.hostId, d)
      )}
      lineageChildRefs={descendantIds?.map((childId) =>
        lineageChildRef(worktrees.get(childId)!, REPO)
      )}
      lineageChildren={children}
      lineageChildrenStyle={rows.getLineageChildrenInlineStyle(rows.LINEAGE_CHILDREN_INLINE_OFFSET)}
      onLineageToggle={childCount > 0 ? () => {} : undefined}
    />
  )
}

function setup(): void {
  seedWorkspaces(SEEDS, now)
  seedReviewStates()
  useAppStore.setState((state) => ({
    settings: state.settings
      ? { ...state.settings, experimentalNewWorktreeCardStyle: true, worktreeCardDetailsRow: true }
      : null,
    repos: [REPO, OFFLINE_REPO],
    worktreeCardProperties: ['status', 'pr', 'automation', 'cli', 'comment', 'ports'],
    worktreesByRepo: {
      [FIXTURE_REPO.id]: [...worktrees.values()].filter((w) => w.repoId === FIXTURE_REPO.id),
      [OFFLINE_REPO.id]: [worktrees.get('ti-offline')!]
    }
  }))
  seedBranchReview()
}

const Frame = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
  <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
    {children}
  </div>
)

export const statusPills = defineFixture({
  width: 320,
  setup,
  render: () => (
    <Frame>
      <Card id="ti-quiet" />
      <Card id="ti-needs" />
      <Card id="ti-failed" />
      <Card id="ti-offline" />
    </Frame>
  )
})

export const nestedAndLongTitles = defineFixture({
  width: 320,
  setup,
  render: () => (
    <Frame>
      <Card id="ti-parent" descendantIds={['ti-child', 'ti-grandchild']}>
        <Card id="ti-child" nested descendantIds={['ti-grandchild']}>
          <Card id="ti-grandchild" nested />
        </Card>
      </Card>
      <Card id="ti-long" />
      <Card id="ti-prs" descendantIds={CHILD_IDS} collapsed />
      <Card id="ti-mixed-3" />
      <Card id="ti-mixed-many" />
      <Card id="ti-plain" />
      <Card id="ti-detached" />
    </Frame>
  )
})

export const narrowSidebar = defineFixture({ ...nestedAndLongTitles, width: 240 })

export const reviewIconStates = defineFixture({
  width: 320,
  setup: () => {
    setup()
    useAppStore.setState((state) => ({
      settings: state.settings
        ? { ...state.settings, experimentalNewWorktreeCardStyle: false }
        : null
    }))
  },
  render: () => (
    <Frame>
      <Card id="ti-pr-selected" isActive />
      <Card id="ti-pr-active-stateless" isActive />
      <Card id="ti-pr-passing" />
      <Card id="ti-pr-cancelled" />
      <Card id="ti-pr-draft" />
      <Card id="ti-pr-merged" />
      <Card id="ti-pr-closed" />
      <Card id="ti-pr-stateless" />
    </Frame>
  )
})

// A merged stored PR must not hide the branch's newer review in the title icon.
export const newerBranchReview = defineFixture({
  width: 320,
  setup,
  render: () => (
    <Frame>
      <Card id="ti-newer-pr" />
    </Frame>
  )
})
