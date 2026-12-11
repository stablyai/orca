import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Dialog } from '@/components/ui/dialog'
import { REPO_COLORS } from '../../../../../shared/repository/appearance/repo-badge-color'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  createDefaultWorkspaceCleanupFilterState,
  DEFAULT_WORKSPACE_CLEANUP_SORT
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-filter-model'
import { WorkspaceCleanupDialogHeader } from './workspace-cleanup-dialog-header'
import { WorkspaceCleanupFilterBar } from '../browse/workspace-cleanup-filter-bar'
import type { WorkspaceCleanupFacetCounts } from '../browse/workspace-cleanup-facet-panel-model'
import { WorkspaceCleanupGroupCards } from './workspace-cleanup-group-cards'
import { WorkspaceCleanupSelectAllBar } from './workspace-cleanup-select-all-bar'
import { WorkspaceCleanupPickFooter } from './workspace-cleanup-pick-footer'
import { CandidateRow } from '../candidate-list/workspace-cleanup-candidate-row'
import type { WorkspaceCleanupReviewInfo } from '../candidate-evidence/workspace-cleanup-review-lookup'

const COUNTS: WorkspaceCleanupFacetCounts = {
  activity: 0,
  size: 0,
  status: 0,
  agent: 0,
  git: 0,
  review: 0,
  ticket: 0,
  context: 0,
  location: 0,
  safety: 0
}
const NOW = 1_700_000_000_000
const NO_REVIEW: WorkspaceCleanupReviewInfo = {
  hasReview: false,
  label: null,
  state: null,
  provider: null,
  title: null
}
const NO_CONTEXT: WorkspaceCleanupCandidate['localContext'] = {
  terminalTabCount: 0,
  cleanEditorTabCount: 0,
  browserTabCount: 0,
  diffCommentCount: 0,
  newestDiffCommentAt: null,
  finishedAgentCount: 0
}
const noop = (): void => {}

function Top({
  selected = 0,
  scanning = false,
  sizes = true,
  query = '',
  refreshing = false,
  freshnessLabel = 'Scanned 45s ago',
  selectedSizeLabel = null,
  children
}: {
  selected?: number
  scanning?: boolean
  sizes?: boolean
  query?: string
  refreshing?: boolean
  freshnessLabel?: string | null
  selectedSizeLabel?: string | null
  children?: React.ReactNode
}): React.JSX.Element {
  const filters = { ...createDefaultWorkspaceCleanupFilterState(), query }
  return (
    // The title needs a Dialog context; the root alone renders no overlay.
    <Dialog>
      <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-dialog-surface">
        <WorkspaceCleanupDialogHeader
          title="Review workspaces"
          freshnessLabel={freshnessLabel}
          loading={refreshing}
          onRefresh={noop}
          onClose={noop}
        />
        <WorkspaceCleanupFilterBar
          scopeTabs={
            <WorkspaceCleanupGroupCards
              active="nothing-local"
              summaries={{
                'nothing-local': { count: children ? 3 : 46, selectedCount: selected },
                'local-files': { count: children ? 1 : 35, selectedCount: 0 },
                'cannot-delete': { count: children ? 1 : 3, selectedCount: 0 }
              }}
              onChange={noop}
            />
          }
          facetProps={{
            filters,
            counts: COUNTS,
            totalCount: 5,
            options: { workspaceStatuses: [], hostIds: [], repos: [], reviewProviders: [] },
            onPatch: noop
          }}
          facetPanelOpen={false}
          onFacetPanelOpenChange={noop}
          matchedCount={query ? 2 : 5}
          hasActiveFilters={query.length > 0}
          gitEvidence={{ pendingCount: refreshing ? 4 : 0, totalCount: 5 }}
          sizeScan={sizes ? { scanning, scannedCount: 2, totalCount: 5, onRun: noop } : null}
          sort={DEFAULT_WORKSPACE_CLEANUP_SORT}
          onToggleSortField={noop}
          onQueryChange={noop}
          onClearFilters={noop}
          onClearAppliedFilter={noop}
        />
        <WorkspaceCleanupSelectAllBar
          selectableCount={children ? 3 : 46}
          selectedBulkCount={selected}
          selectedDisplayedCount={selected}
          sort={DEFAULT_WORKSPACE_CLEANUP_SORT}
          onToggle={noop}
        />
        {children}
        <WorkspaceCleanupPickFooter
          selectedCount={selected}
          selectedSizeLabel={selectedSizeLabel}
          deleteBlocked={false}
          onClearSelection={noop}
          onClose={noop}
          onDelete={noop}
        />
      </div>
    </Dialog>
  )
}

function makeSeededCandidate(
  name: string,
  overrides: Partial<WorkspaceCleanupCandidate> = {}
): WorkspaceCleanupCandidate {
  return {
    worktreeId: `orca::/Users/dev/code/orca/${name}`,
    repoId: 'orca',
    repoName: 'orca',
    connectionId: null,
    executionHostId: 'local',
    displayName: name,
    branch: name,
    path: `/Users/dev/code/orca/${name}`,
    reasons: [],
    blockers: [],
    lastActivityAt: NOW,
    localContext: NO_CONTEXT,
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW },
    fingerprint: name,
    ...overrides
  }
}

export const idle = defineFixture({ width: 900, render: () => <Top /> })

export const selected = defineFixture({
  width: 900,
  render: () => (
    <Top
      selected={2}
      freshnessLabel="Scanned 45s ago · selections kept"
      selectedSizeLabel="208 MB"
    />
  )
})

export const optionOneDialog = defineFixture({
  width: 900,
  render: () => {
    const repo = { badgeColor: REPO_COLORS[0] }
    const rows: {
      candidate: WorkspaceCleanupCandidate
      activity: string
      size: string | null
      review: WorkspaceCleanupReviewInfo
      selected?: boolean
      expanded?: boolean
    }[] = [
      {
        candidate: makeSeededCandidate('cleanup-stale-cache', { reasons: ['merged'] }),
        activity: '4d ago',
        size: '120 MB',
        review: {
          hasReview: true,
          label: 'PR #812',
          state: 'merged',
          provider: 'github',
          title: null
        },
        selected: true
      },
      {
        candidate: makeSeededCandidate('feat-billing-webhook', { reasons: ['merged'] }),
        activity: '12d ago',
        size: '88 MB',
        review: {
          hasReview: true,
          label: 'PR #841',
          state: 'merged',
          provider: 'github',
          title: null
        },
        selected: true
      },
      {
        candidate: makeSeededCandidate('mystery-branch', {
          blockers: ['git-status-error'],
          git: { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null },
          lastActivityAt: 0
        }),
        activity: 'Activity unknown',
        size: null,
        review: NO_REVIEW,
        expanded: true
      }
    ]
    return (
      <Top
        selected={2}
        freshnessLabel="Scanned 45s ago · selections kept"
        selectedSizeLabel="208 MB"
      >
        <div>
          {rows.map((row, index) => (
            <CandidateRow
              key={row.candidate.worktreeId}
              identity={`local:null:${row.candidate.worktreeId}`}
              candidate={row.candidate}
              reviewInfo={row.review}
              repo={repo}
              group="nothing-local"
              expanded={row.expanded ?? false}
              last={index === rows.length - 1}
              lastActivityLabel={row.activity}
              sizeLabel={row.size}
              showSizeColumn
              selected={row.selected ?? false}
              onIgnore={noop}
              onRestore={noop}
              onRemove={noop}
              onForgetLocally={noop}
              onDeleteAnyway={noop}
              onToggleExpanded={noop}
              onToggleSelected={noop}
              onView={noop}
            />
          ))}
        </div>
      </Top>
    )
  }
})

export const scanningSizes = defineFixture({
  width: 900,
  render: () => <Top scanning query="orca" />
})

export const sizesMeasured = defineFixture({ width: 900, render: () => <Top sizes={false} /> })

export const narrow = defineFixture({ width: 560, render: () => <Top selected={1} /> })

export const refreshing = defineFixture({ width: 900, render: () => <Top refreshing /> })
