import React from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { buildWorktreeOccurrencePlan } from '../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import { appendWorktreeRows } from '../../../../shared/sidebar-list/sections/row-builders'
import { getWorktreeLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import type { Row } from '../../../../shared/sidebar-list/row-types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { AttachedWorktreeCards } from './AttachedWorktreeCards'
import { isWorktreeItemRow } from './worktree-list/listing/renderable-rows'
import { LineageGuidesFixturePreview } from './worktree-list/rows/lineage-guides-fixture-preview'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from './worktree-card-slot-fixture-seeds'
import { appStoreActions } from '@/store/actions'

const seeds: WorkspaceSeed[] = [
  { id: 'root', name: 'dependency-audit', agents: [] },
  { id: 'intermediate', name: 'update-lockfile', agents: [] },
  {
    id: 'approval',
    name: 'approve-install',
    agents: [{ agentType: 'codex', state: 'waiting', minutesAgo: 1 }]
  },
  { id: 'checks', name: 'verify-checks', agents: [] },
  { id: 'results', name: 'collect-results', agents: [] },
  { id: 'lint', name: 'lint-workspace', agents: [] },
  { id: 'notes', name: 'release-notes', agents: [] }
]

const now = Date.now()
const worktrees = seeds.map((seed): Worktree => ({
  ...makeWorktree(seed, now),
  hostId: 'local'
}))
const [root, intermediate, approval, checks, results, lint, notes] = worktrees
const roots = [root]

const childrenByParentIdentity = new Map([
  [getWorktreeHostIdentity(root), [intermediate, notes]],
  [getWorktreeHostIdentity(intermediate), [approval, checks, lint]],
  [getWorktreeHostIdentity(checks), [results]]
])
const botChildrenByParentIdentity = new Map(childrenByParentIdentity)
// A stale back edge at the deepest row must neither add a toggle nor re-enter the root.
botChildrenByParentIdentity.set(getWorktreeHostIdentity(results), [root])

const sectionKey = 'dependency-audit'
const plan = buildWorktreeOccurrencePlan({
  rows: worktrees,
  childrenByParentIdentity,
  identityOf: getWorktreeHostIdentity,
  isPinned: (worktree) => worktree.isPinned,
  duplicatePinned: false,
  sectionsOf: () => [{ key: sectionKey, items: worktrees }]
})

function Preview({ newCardStyle }: { newCardStyle: boolean }): React.JSX.Element {
  const collapsedGroups = useAppStoreKey('collapsedGroups')
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const rows: Row[] = []
  appendWorktreeRows(rows, () => FIXTURE_REPO, plan, {
    collapsedGroups,
    groupDepth: 0,
    sectionKey
  })
  return (
    <div className="grid grid-cols-2 gap-3">
      <section className="min-w-0">
        <h2 className="mb-1.5 text-sm font-medium">Workspace list</h2>
        <LineageGuidesFixturePreview
          rows={rows.filter(isWorktreeItemRow)}
          newCardStyle={newCardStyle}
          onToggleGroup={toggleCollapsedGroup}
        />
      </section>
      <section className="min-w-0" data-attached-lineage-preview="">
        <h2 className="mb-1.5 text-sm font-medium">Bot workspaces</h2>
        <div className="flex flex-col gap-1 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
          <AttachedWorktreeCards
            roots={roots}
            lineageChildrenByParentIdentity={botChildrenByParentIdentity}
            compactLine
            lineOwnerHostId="local"
          />
        </div>
      </section>
    </div>
  )
}

function lineageFixture(newCardStyle: boolean, collapsedWorktree?: Worktree) {
  return defineFixture({
    width: 664,
    setup: () => {
      seedWorkspaces(seeds, now)
      useAppStore.setState({
        settings: {
          ...getDefaultSettings('/home/fixture'),
          experimentalNewWorktreeCardStyle: newCardStyle
        },
        worktreeCardProperties: ['status', 'branch'],
        worktreesByRepo: { [FIXTURE_REPO.id]: worktrees },
        collapsedGroups: new Set(
          collapsedWorktree ? [getWorktreeLineageGroupKey(collapsedWorktree)] : []
        )
      })
    },
    render: () => <Preview newCardStyle={newCardStyle} />
  })
}

export const legacyExpanded = lineageFixture(false)
export const legacyIntermediateCollapsed = lineageFixture(false, intermediate)
export const legacyRootCollapsed = lineageFixture(false, root)
export const newExpanded = lineageFixture(true)
export const newIntermediateCollapsed = lineageFixture(true, intermediate)
export const newRootCollapsed = lineageFixture(true, root)

const highlightSeeds: WorkspaceSeed[] = [
  {
    id: 'wt-login',
    name: 'fix-login-redirect',
    agents: [
      {
        agentType: 'claude',
        state: 'working',
        minutesAgo: 2,
        toolName: 'Edit',
        toolInput: 'session.ts'
      }
    ]
  },
  { id: 'wt-docs', name: 'docs-typo-sweep', agents: [] }
]
const highlightRoots = highlightSeeds.map((seed) => makeWorktree(seed, now))

function highlightFixture(agentDashboardDrawerOpen: boolean) {
  return defineFixture({
    width: 320,
    setup: () => {
      seedWorkspaces(highlightSeeds, now)
      useAppStore.setState({
        activeView: 'terminal',
        activeWorkspaceKey: worktreeWorkspaceKey('wt-login'),
        activeWorktreeId: 'wt-login',
        repos: [FIXTURE_REPO],
        agentDashboardDrawerOpen
      })
    },
    render: () => (
      <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
        <AttachedWorktreeCards roots={highlightRoots} lineageChildrenByParentIdentity={new Map()} />
      </div>
    )
  })
}

export const currentWorkspace = highlightFixture(false)
export const dashboardOpen = highlightFixture(true)
