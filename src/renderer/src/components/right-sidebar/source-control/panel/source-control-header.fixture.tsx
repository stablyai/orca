import { useState } from 'react'
import type { GitBranchCompareSummary } from '#shared/git/diff/git-diff-compare-types'
import type { GitBranchLineTotal, GitStatusEntry } from '#shared/git/status/git-status-types'
import type { SourceControlViewMode } from '#shared/ui-chrome/ui-chrome-types'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { BranchPicker } from '../branches/BranchPicker'
import type { PrimaryAction } from '@/lib/source-control/actions/source-control-primary-action-types'
import { GitGraphOpenButton } from '../sync/git-graph-open-button'
import { SourceControlChangeScopeBar } from './change-scope-bar'
import { ALL_CHANGES_SCOPE, type SourceControlChangeScope } from './change-scope'
import { SourceControlHeaderOverflowMenu } from './header-overflow-menu'
import { CompareUnavailable } from '../sync/compare-summary'
import {
  shouldShowSourceControlCompareUnavailableCard,
  SourceControlHeaderToolbar
} from './header-toolbar'
import { OperationRow } from './operation-row'
import { SourceControlViewModeToggle } from './view-mode-toggle'
import type { SourceControlPanelReadyProps } from './panel-props'
import {
  FixtureCommitComposer,
  FixtureFileRows,
  FixtureFolderCard,
  hostedReviewFor,
  PR_REVIEW_STATE_KEYS,
  type HostedReviewFixtureKey
} from './source-control-header-fixture-layout'

type Scenario = {
  branch?: string
  detached?: boolean
  behind?: number
  ahead?: number
  lines?: { added: number; removed: number } | null
  compare?: 'ready' | 'loading' | 'error' | 'no-merge-base' | 'invalid-base' | 'unborn-head'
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
}

const FILES: GitStatusEntry[] = [
  { path: 'src/settings/settings-pane.tsx', status: 'modified', area: 'unstaged' },
  { path: 'src/settings/use-settings.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/panel/header-toolbar.tsx', status: 'added', area: 'unstaged' }
]

const COMMIT = {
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
    baseRef: 'origin/main',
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
  if (
    scenario.compare === 'no-merge-base' ||
    scenario.compare === 'invalid-base' ||
    scenario.compare === 'unborn-head'
  ) {
    return { ...base, baseRef: 'refs/remotes/origin/main', status: scenario.compare }
  }
  return { ...base, status: 'ready' }
}

function Panel(scenario: Scenario) {
  const [filterQuery, setFilterQuery] = useState(scenario.filterQuery ?? '')
  const [filterExpanded, setFilterExpanded] = useState(scenario.filterExpanded ?? false)
  const [changeScope, setChangeScope] = useState(scenario.scope ?? ALL_CHANGES_SCOPE)
  const [menuOpen, setMenuOpen] = useState(false)
  const [viewMode, setViewMode] = useState(scenario.viewMode ?? 'tree')
  const isFolderCard = scenario.layout === 'folderCard'
  const hasGit = scenario.layout !== 'noGit'
  const files = scenario.clean ? [] : FILES
  const branch = scenario.branch ?? 'feature/settings-panel'
  const headDisplay = hasGit
    ? getWorktreeGitIdentityDisplay(
        scenario.detached ? { head: '3f9c2a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a' } : { branch }
      )
    : null
  const summary = hasGit ? summaryFor(scenario) : null
  const compareFailureShownBelow =
    changeScope.kind === 'all' &&
    shouldShowSourceControlCompareUnavailableCard(
      summary,
      files.length > 0,
      false,
      Boolean(filterQuery.trim())
    )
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
    compareBaseRef: 'origin/main',
    entries: files.map((entry) => ({ ...entry, added: 12, removed: 3 })),
    gitHistoryContextKey: 'fixture-history',
    gitHistoryState: { status: 'ready', result: null },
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
              hostLabel="This Mac"
              workspaceLabel="settings-panel"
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
        compareBaseRef={hasGit ? 'origin/main' : null}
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
        compareFailureShownBelow={compareFailureShownBelow}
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
          <FixtureFileRows files={files} viewMode={viewMode} />
          {summary && compareFailureShownBelow ? (
            <CompareUnavailable summary={summary} onChangeBaseRef={() => {}} onRetry={() => {}} />
          ) : null}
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
function panelWidth(width: number): number {
  return width + FRAME_PADDING
}

const LONG_BRANCH = 'someone/very-long-branch-name-for-the-onboarding-flow-v2'

function variants(scenario: Scenario) {
  return {
    narrow: defineFixture({ width: panelWidth(240), render: () => <Panel {...scenario} /> }),
    standard: defineFixture({ width: panelWidth(264), render: () => <Panel {...scenario} /> }),
    minimum: defineFixture({ width: panelWidth(220), render: () => <Panel {...scenario} /> }),
    wide: defineFixture({ width: panelWidth(400), render: () => <Panel {...scenario} /> })
  }
}

const behind = variants({ behind: 45 })
export const behindMinimum = behind.minimum
export const behindNarrow = behind.narrow
export const behindStandard = behind.standard
export const behindWide = behind.wide

const upToDate = variants({})
export const upToDateMinimum = upToDate.minimum
export const upToDateNarrow = upToDate.narrow
export const upToDateStandard = upToDate.standard
export const upToDateWide = upToDate.wide

const prOpen = variants({ review: 'open', ahead: 3 })
export const prOpenMinimum = prOpen.minimum
export const prOpenNarrow = prOpen.narrow
export const prOpenStandard = prOpen.standard
export const prOpenWide = prOpen.wide

const longBranch = variants({ branch: LONG_BRANCH, behind: 128, ahead: 3, review: 'open' })
export const longBranchMinimum = longBranch.minimum
export const longBranchNarrow = longBranch.narrow
export const longBranchStandard = longBranch.standard
export const longBranchWide = longBranch.wide

const longBranchCreate = variants({ branch: LONG_BRANCH, behind: 128 })
export const longBranchCreatePrMinimum = longBranchCreate.minimum
export const longBranchCreatePrNarrow = longBranchCreate.narrow
export const longBranchCreatePrWide = longBranchCreate.wide

const detached = variants({ detached: true, review: null, behind: 2 })
export const detachedMinimum = detached.minimum
export const detachedNarrow = detached.narrow
export const detachedStandard = detached.standard
export const detachedWide = detached.wide

const remoteOldHost = variants({ behind: 4, graphSupported: false })
export const remoteOldHostNarrow = remoteOldHost.narrow
export const remoteOldHostWide = remoteOldHost.wide

const rebasingLong = variants({ rebasing: 'feature/very-long-example-branch-name-for-testing' })
export const rebasingLongMinimum = rebasingLong.minimum
export const rebasingLongWide = rebasingLong.wide
const rebasingShort = variants({ rebasing: 'feature/ledger' })
export const rebasingShortMinimum = rebasingShort.minimum
export const rebasingShortWide = rebasingShort.wide

export const compareLoading = defineFixture({
  width: panelWidth(264),
  render: () => <Panel compare="loading" />
})
export const compareFailed = defineFixture({
  width: panelWidth(264),
  render: () => <Panel compare="error" />
})
export const compareUnrelated = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review="open" compare="no-merge-base" />
})
export const compareUnrelatedWithChanges = defineFixture({
  width: panelWidth(264),
  render: () => <Panel lines={null} review="open" compare="no-merge-base" />
})
export const compareInvalidBase = defineFixture({
  width: panelWidth(220),
  render: () => <Panel clean lines={null} review="open" compare="invalid-base" />
})
export const compareUnbornHead = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review={null} compare="unborn-head" />
})
export const compareErrorClean = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review="open" compare="error" />
})
export const compareInvalidBaseScopeMenu = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review="open" compare="invalid-base" />,
  interact: (frame) => {
    frame
      .querySelector<HTMLElement>('[data-testid="source-control-change-scope-trigger"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }
})
export const nothingToShow = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review={null} />
})
export const creatingPr = defineFixture({
  width: panelWidth(240),
  render: () => <Panel review="creating" behind={45} />
})
export const createPrDisabled = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="disabled" />
})
export const unlinkedPr = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="unlinked" />
})
const filterOpen = variants({ filterExpanded: true, filterQuery: 'settings', behind: 45 })
export const filterOpenMinimum = filterOpen.minimum
export const filterOpenNarrow = filterOpen.narrow
export const filterOpenStandard = filterOpen.standard
export const filterOpenWide = filterOpen.wide

export const filterActive = defineFixture({
  width: panelWidth(240),
  render: () => <Panel filterQuery="settings" behind={45} />
})

const uncommitted = variants({ scope: { kind: 'uncommitted' }, behind: 45 })
export const uncommittedMinimum = uncommitted.minimum
export const uncommittedNarrow = uncommitted.narrow
export const uncommittedStandard = uncommitted.standard
export const uncommittedWide = uncommitted.wide

const folderCard = variants({ layout: 'folderCard', filterExpanded: true, filterQuery: 'settings' })
export const treeView = defineFixture({
  width: panelWidth(264),
  render: () => <Panel scope={{ kind: 'uncommitted' }} behind={45} viewMode="tree" />
})
export const listView = defineFixture({
  width: panelWidth(264),
  render: () => <Panel scope={{ kind: 'uncommitted' }} behind={45} viewMode="list" />
})

export const folderCardMinimum = folderCard.minimum
export const folderCardNarrow = folderCard.narrow
export const folderCardStandard = folderCard.standard
export const folderCardWide = folderCard.wide

const noGit = variants({ layout: 'noGit', filterExpanded: true, filterQuery: 'settings' })
export const noGitMinimum = noGit.minimum
export const noGitNarrow = noGit.narrow
export const noGitStandard = noGit.standard
export const noGitWide = noGit.wide

export const commitScope = defineFixture({
  width: panelWidth(240),
  render: () => (
    <Panel
      scope={{ kind: 'commit', commit: COMMIT, pickedBaseOid: 'b1', pickedFromBranchPage: true }}
    />
  )
})
function openOverflowMenu(frame: HTMLElement): void {
  frame
    .querySelector('button[aria-label="More source control actions"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}
export const overflowOpen = defineFixture({
  width: panelWidth(264),
  render: () => <Panel behind={45} />,
  interact: openOverflowMenu
})
export const overflowOpenGraphUnsupported = defineFixture({
  width: panelWidth(264),
  render: () => <Panel behind={45} graphSupported={false} />,
  interact: openOverflowMenu
})

export const prReviewStates = defineFixture({
  width: panelWidth(280),
  render: () => (
    <div className="flex flex-col divide-y divide-border bg-sidebar text-foreground">
      {PR_REVIEW_STATE_KEYS.map((key) => (
        <div key={key}>
          <div className="px-3 pt-1 text-[10px] font-mono text-muted-foreground">{key}</div>
          <Panel review={key} ahead={2} clean headerOnly />
        </div>
      ))}
    </div>
  )
})

export const prOpenFailureMinimum = defineFixture({
  width: panelWidth(220),
  render: () => <Panel branch={LONG_BRANCH} behind={128} ahead={3} review="openFailure" />
})
export const prOpenFailure = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="openFailure" ahead={2} />
})
export const folderCardPrOpenFailure = defineFixture({
  width: panelWidth(264),
  render: () => <Panel layout="folderCard" review="openFailure" ahead={2} />
})
