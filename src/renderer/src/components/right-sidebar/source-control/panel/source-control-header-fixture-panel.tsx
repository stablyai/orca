import { useEffect, useState } from 'react'
import type { GitBranchCompareSummary } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type {
  GitBranchLineTotal,
  GitStatusEntry
} from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { BranchPicker } from '../branches/BranchPicker'
import type { PrimaryAction } from '../review/source-control-primary-action-types'
import { GitGraphOpenButton } from '../sync/git-graph-open-button'
import { SourceControlChangeScopeBar } from './change-scope-bar'
import { ALL_CHANGES_SCOPE, type SourceControlChangeScope } from './change-scope'
import { SourceControlHeaderOverflowMenu } from './header-overflow-menu'
import { SourceControlHeaderToolbar } from './header-toolbar'
import { OperationRow } from './operation-row'
import { SourceControlViewModeToggle } from './view-mode-toggle'
import type { SourceControlPanelReadyProps } from './panel-props'
import {
  FIXTURE_COMMITTED_FILES,
  FixtureCommitComposer,
  FixtureFileRows,
  FixtureFolderCard,
  FixtureSections,
  fixtureHistoryItems,
  fixtureHistoryPage,
  hostedReviewFor,
  type HostedReviewFixtureKey
} from './source-control-header-fixture-layout'

export type Scenario = {
  branch?: string
  detached?: boolean
  behind?: number
  ahead?: number
  lines?: { added: number; removed: number } | null
  compare?: 'ready' | 'loading' | 'error'
  review?: 'create' | 'creating' | 'disabled' | 'unlinked' | HostedReviewFixtureKey | null
  filterExpanded?: boolean
  filterQuery?: string
  scope?: SourceControlChangeScope
  graphSupported?: boolean
  viewMode?: SourceControlViewMode
  layout?: 'folderCard' | 'noGit'
  clean?: boolean
  headerOnly?: boolean
  /** A paused rebase on this branch, which replaces the HEAD row. */
  rebasing?: string
  /** Commits the history page lists; 50 is a full page with more behind it. */
  commits?: number
  /** No compare base: no status line or Committed section, and the menu lists recent commits. */
  noBase?: boolean
  /** A compare base other than the repo default. */
  customBase?: boolean
  /** Index into the commit list of the picked commit. */
  picked?: number
  /** Draw the Changes and Committed sections under the file-list header. */
  sections?: boolean
  /** The commits menu's history read: still loading, failed, or loading for this long after the menu opens. */
  history?: 'loading' | 'error' | { loadsAfterMs: number }
}

const FILES: GitStatusEntry[] = [
  { path: 'src/settings/settings-pane.tsx', status: 'modified', area: 'unstaged' },
  { path: 'src/settings/use-settings.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/panel/header-toolbar.tsx', status: 'added', area: 'unstaged' }
]

export const COMMIT = {
  id: '4be1f02000000000000000000000000000000000',
  displayId: '4be1f02',
  parentIds: [],
  subject: 'Move settings sections into tabs',
  message: 'Move settings sections into tabs',
  author: 'Sam Rivera',
  timestamp: 1_763_000_000_000
}

function createPrAction(disabled: boolean): PrimaryAction {
  return {
    kind: 'create_pr',
    label: 'Create PR',
    title: disabled ? 'Push this branch before creating a PR' : 'Create a pull request',
    disabled
  }
}

function summaryFor(scenario: Scenario): GitBranchCompareSummary {
  const base = {
    baseRef: scenario.customBase ? 'origin/develop' : 'origin/main',
    baseOid: 'b1',
    compareRef: scenario.branch ?? 'feature/settings-panel',
    headOid: 'h1',
    mergeBase: 'm1',
    changedFiles: scenario.clean ? 0 : 34,
    commitsAhead: scenario.ahead ?? 0,
    commitsBehind: scenario.behind ?? 0
  }
  if (scenario.compare === 'loading') {
    return { ...base, status: 'loading' }
  }
  if (scenario.compare === 'error') {
    return { ...base, status: 'error', errorMessage: 'Could not read origin/main' }
  }
  return { ...base, status: 'ready' }
}

export function Panel(scenario: Scenario) {
  const [filterQuery, setFilterQuery] = useState(scenario.filterQuery ?? '')
  const [filterExpanded, setFilterExpanded] = useState(scenario.filterExpanded ?? false)
  const [items] = useState(() => fixtureHistoryItems(scenario.commits ?? 3))
  const page = fixtureHistoryPage(scenario, items)
  const [changeScope, setChangeScope] = useState<SourceControlChangeScope>(() => {
    const pick = scenario.picked === undefined ? undefined : items[scenario.picked]
    return pick
      ? { kind: 'commit', commit: pick, pickedBaseOid: 'b1', pickedFromBranchPage: !!page.branch }
      : (scenario.scope ?? ALL_CHANGES_SCOPE)
  })
  const [menuOpen, setMenuOpen] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(scenario.history === undefined)
  const loadsAfterMs = typeof scenario.history === 'object' ? scenario.history.loadsAfterMs : null
  useEffect(() => {
    if (!menuOpen || loadsAfterMs === null) {
      return
    }
    const timer = window.setTimeout(() => setHistoryLoaded(true), loadsAfterMs)
    return () => window.clearTimeout(timer)
  }, [menuOpen, loadsAfterMs])
  const [viewMode, setViewMode] = useState(scenario.viewMode ?? 'list')
  const isFolderCard = scenario.layout === 'folderCard'
  const hasGit = scenario.layout !== 'noGit'
  const files = scenario.clean ? [] : FILES
  const branch = scenario.branch ?? 'feature/settings-panel'
  const headDisplay = hasGit
    ? getWorktreeGitIdentityDisplay(
        scenario.detached ? { head: '3f9c2a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a' } : { branch }
      )
    : null
  const summary = hasGit && !scenario.noBase ? summaryFor(scenario) : null
  const compareBaseRef =
    !hasGit || scenario.noBase ? null : scenario.customBase ? 'origin/develop' : 'origin/main'
  const lines = scenario.lines === undefined ? { added: 1530, removed: 145 } : scenario.lines
  const branchLineTotal: GitBranchLineTotal | null =
    hasGit && lines ? { ...lines, mergeBase: 'm1' } : null
  const graphSupport = { support: scenario.graphSupported ?? true, recheck: () => {} }
  const panelActions = {
    sourceControlViewMode: viewMode,
    viewModeToggleDisabled: false,
    onToggleViewMode: () => setViewMode((mode) => (mode === 'tree' ? 'list' : 'tree')),
    onChangeBaseRef: () => {},
    onRefreshBranchCompare: () => {},
    branchCompareRefreshDisabled: !hasGit,
    diffCommentCount: hasGit && !scenario.clean ? 2 : 0,
    onExpandNotes: () => {},
    onOpenGitGraph: hasGit ? () => {} : undefined,
    gitGraphDisabled: graphSupport.support !== true
  }
  const filter = {
    filterQuery,
    filterExpanded,
    onFilterQueryChange: setFilterQuery,
    onFilterExpandedChange: setFilterExpanded
  }
  const review = hasGit && scenario.review === undefined ? 'create' : scenario.review
  const model = {
    branchEntries: files.map((entry) => ({ ...entry, added: 40, removed: 4 })),
    branchLineTotal,
    branchSummary: summary,
    changeScope,
    changeScopeMenuOpen: menuOpen,
    commitScopeFiles:
      changeScope.kind === 'commit'
        ? { commitId: changeScope.commit.id, status: 'ready', entries: files }
        : null,
    branchName: scenario.detached ? '' : branch,
    compareBaseRef,
    entries: files.map((entry) => ({ ...entry, added: 12, removed: 3 })),
    gitHistoryContextKey: 'fixture-history',
    gitHistoryState:
      scenario.history === 'error'
        ? { status: 'error', error: 'fatal: could not read history' }
        : historyLoaded
          ? { status: 'ready', result: page }
          : { status: 'loading' },
    openAllDiffs: () => {},
    openHistoryCommitDiff: async () => {},
    refreshGitHistory: async () => {},
    resolveSplitTargetGroupId: () => undefined,
    setBaseRefDialogOpen: () => {},
    setChangeScope,
    setChangeScopeMenuOpen: setMenuOpen
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bar reads only the fields above.
  const props = {
    currentWorktreeId: 'fixture-workspace',
    worktreePath: '/workspace/settings-panel',
    model
  } as unknown as SourceControlPanelReadyProps
  const content = (
    <div className={`flex flex-col text-foreground ${isFolderCard ? '' : 'bg-sidebar'}`}>
      <SourceControlHeaderToolbar
        {...filter}
        headControl={
          headDisplay?.kind === 'branch' ? (
            <BranchPicker
              branch={branch}
              blocker={null}
              context={{ target: { kind: 'local' }, worktreeId: 'w', worktreePath: '/w' }}
              repoId="repo"
              hostId="local"
              hostLabel="This Mac"
              workspaceLabel="settings-panel"
              workspaces={new Map()}
              onOpenWorkspace={() => {}}
              onSwitched={() => {}}
            />
          ) : undefined
        }
        headDisplay={headDisplay}
        visibleCreatePrHeaderAction={
          review === 'create'
            ? createPrAction(false)
            : review === 'disabled' || review === 'creating'
              ? createPrAction(true)
              : null
        }
        hostedReview={hostedReviewFor(review)}
        onCreatePrHeaderClick={() => {}}
        onOpenHostedReviewInChecks={() => {}}
        suppressedGitHubPRNumber={review === 'unlinked' ? 812 : null}
        onRelinkSuppressedGitHubPR={() => {}}
        panelActions={panelActions}
        onRefreshBranchCompare={() => {}}
        branchSummary={summary}
        compareBaseRef={compareBaseRef}
        defaultBaseRef={hasGit ? 'origin/main' : null}
        branchLineTotal={branchLineTotal}
        operationRow={
          scenario.rebasing ? (
            <OperationRow
              operation="rebase"
              branch={scenario.rebasing}
              primary={{ kind: 'resolve', busy: false, onPress: () => {} }}
              abort={{ unavailable: false, busy: false, onAbort: () => {} }}
              abortTargetKey="fixture|rebase"
            />
          ) : null
        }
        graphControl={
          isFolderCard ? (
            <GitGraphOpenButton
              worktreeId={props.currentWorktreeId}
              support={graphSupport}
              onOpen={() => {}}
            />
          ) : null
        }
        toolsInFileListHeader={hasGit}
      />
      {hasGit && !scenario.headerOnly ? (
        <div className="pt-1">
          <FixtureCommitComposer hasChanges={files.length > 0} />
          <div>
            <SourceControlChangeScopeBar
              {...props}
              graphSupported={graphSupport.support === true}
              filter={isFolderCard ? null : filter}
              overflowMenu={
                isFolderCard ? null : (
                  <>
                    <SourceControlViewModeToggle panelActions={panelActions} className="size-5" />
                    <SourceControlHeaderOverflowMenu
                      panelActions={panelActions}
                      triggerClassName="size-5"
                    />
                  </>
                )
              }
            />
          </div>
          {scenario.sections ? (
            <FixtureSections
              changes={files.slice(0, 1)}
              committed={
                changeScope.kind === 'commit'
                  ? FIXTURE_COMMITTED_FILES.slice(0, 2)
                  : scenario.noBase || (scenario.commits ?? 3) === 0
                    ? null
                    : FIXTURE_COMMITTED_FILES
              }
              committedLabel={changeScope.kind === 'commit' ? 'Files' : 'Committed'}
              viewMode={viewMode}
            />
          ) : (
            <FixtureFileRows files={files} viewMode={viewMode} />
          )}
        </div>
      ) : null}
    </div>
  )
  return isFolderCard ? (
    <FixtureFolderCard changes={files.length}>{content}</FixtureFolderCard>
  ) : (
    content
  )
}

// The fixture frame pads 16px per side; widths below are the panel's own.
const FRAME_PADDING = 32
export function panelWidth(width: number): number {
  return width + FRAME_PADDING
}
