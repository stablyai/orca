import { useState, type ReactNode } from 'react'
import {
  FOLDER_WORKTREE_CARD_CLASS,
  FolderWorktreeSectionHeader
} from '../../folder-workspaces/folder-worktree-section-header'
import type {
  GitHistoryItem,
  GitHistoryResult
} from '../../../../../../shared/git/history/git-history-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  buildGitStatusSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree
} from '../../../../../../shared/source-control/listing/source-control-tree'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { CommitArea } from '../commit/commit-area'
import { getSourceControlDirectoryActionPaths } from '../listing/directory-action-paths'
import { SectionHeader } from '../listing/section-header'
import { SourceControlTreeDirectoryRow } from '../listing/tree-directory-rows'
import { UncommittedEntryRow } from '../listing/uncommitted-entry-row'
import { resolveCommitAreaPrimaryAction } from '../review/source-control-primary-action'
import type { PrimaryActionInputs } from '../review/source-control-primary-action-types'
import { SourceControlHeaderActionsSlot } from './header-actions-slot'
import { resolveDropdownItems } from './source-control-dropdown-items'
import { SourceControlScopeProvider, type SourceControlScope } from './worktree-scope'

const FOLDER_CARD_OWNER: SourceControlScope = {
  worktreeId: 'fixture-workspace',
  repoId: 'fixture-repo',
  placementWorkspaceId: 'fixture-folder',
  executionHostId: 'local',
  attachedAt: 0,
  repo: {
    id: 'fixture-repo',
    path: '/workspace/settings-panel',
    displayName: 'Settings panel',
    badgeColor: '',
    addedAt: 0
  },
  worktree: {
    id: 'fixture-workspace',
    repoId: 'fixture-repo',
    path: '/workspace/settings-panel',
    head: '4be1f02000000000000000000000000000000000',
    branch: 'refs/heads/feature/settings-panel',
    displayName: 'feature/settings-panel',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isBare: false,
    isMainWorktree: false,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

export function FixtureFolderCard({ changes, children }: { changes: number; children: ReactNode }) {
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null)
  return (
    <section className={FOLDER_WORKTREE_CARD_CLASS}>
      <FolderWorktreeSectionHeader
        repoName={FOLDER_CARD_OWNER.repo.displayName}
        branch={FOLDER_CARD_OWNER.worktree.displayName}
        changeCount={changes}
        expanded
        onToggle={() => {}}
        onOpen={() => {}}
        actionsSlotRef={setActionsSlot}
      />
      <SourceControlHeaderActionsSlot.Provider value={actionsSlot}>
        <SourceControlScopeProvider owner={FOLDER_CARD_OWNER}>
          {children}
        </SourceControlScopeProvider>
      </SourceControlHeaderActionsSlot.Provider>
    </section>
  )
}

export function FixtureCommitComposer({ hasChanges }: { hasChanges: boolean }) {
  const inputs = {
    stagedCount: 0,
    hasUnstagedChanges: hasChanges,
    hasStageableChanges: hasChanges,
    hasPartiallyStagedChanges: false,
    hasMessage: false,
    hasUnresolvedConflicts: false,
    isCommitting: false,
    isRemoteOperationActive: false,
    upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
  } satisfies PrimaryActionInputs
  return (
    <CommitArea
      worktreeId="fixture-workspace"
      groupId={null}
      commitMessage=""
      commitError={null}
      commitFailureRecoveryPrompt={null}
      pushRecovery={null}
      remoteActionError={null}
      isCommitting={false}
      isFixingCommitFailureWithAI={false}
      isFixingPushFailureWithAI={false}
      sourceControlAiActionsVisible
      aiAgentConfigured
      isGenerating={false}
      generateError={null}
      stagedCount={0}
      hasPartiallyStagedChanges={false}
      hasUnresolvedConflicts={false}
      isRemoteOperationActive={false}
      inFlightRemoteOpKind={null}
      primaryAction={resolveCommitAreaPrimaryAction(inputs)}
      dropdownItems={resolveDropdownItems(inputs)}
      onCommitMessageChange={() => {}}
      onGenerate={() => {}}
      onCancelGenerate={() => {}}
      onFixCommitFailureWithAI={() => false}
      onFixPushFailureWithAI={() => false}
      onPrimaryAction={() => {}}
      onDropdownAction={() => {}}
    />
  )
}

export function FixtureFileRows({
  files,
  viewMode
}: {
  files: GitStatusEntry[]
  viewMode: SourceControlViewMode
}) {
  const tree = compactSourceControlTree(buildGitStatusSourceControlTree('unstaged', files))
  const rows = flattenSourceControlTree(tree, new Set()).filter(
    (node) => viewMode === 'tree' || node.type === 'file'
  )
  return rows.map((node) =>
    node.type === 'directory' ? (
      <SourceControlTreeDirectoryRow
        key={node.key}
        node={node}
        actionPaths={getSourceControlDirectoryActionPaths(node)}
        hideBulkActions={false}
        isExecutingBulk={false}
        isCollapsed={false}
        onToggleDirectory={() => {}}
        onRequestDiscardPaths={() => {}}
        onStagePaths={async () => {}}
        onUnstagePaths={async () => {}}
      />
    ) : (
      <UncommittedEntryRow
        key={node.key}
        entryKey={node.key}
        entry={node.entry}
        depth={viewMode === 'tree' ? node.depth : 0}
        showPathHint={viewMode === 'list'}
        currentWorktreeId="fixture-workspace"
        worktreePath="/workspace/settings-panel"
        onRevealInExplorer={() => {}}
        onOpen={() => {}}
        onStage={async () => {}}
        onResolveConflict={async () => {}}
        onUnstage={async () => {}}
        onDiscard={() => {}}
        commentCount={0}
      />
    )
  )
}

const BASE_OPEN_REVIEW: HostedReviewInfo = {
  provider: 'github',
  number: 812,
  title: '',
  state: 'open',
  url: 'https://example.com/pr/812',
  status: 'pending',
  updatedAt: '2026-11-20T00:00:00Z',
  mergeable: 'MERGEABLE'
}

export const FIXTURE_HOSTED_REVIEWS = {
  open: BASE_OPEN_REVIEW,
  openSuccess: { ...BASE_OPEN_REVIEW, number: 1201, status: 'success' },
  openFailure: { ...BASE_OPEN_REVIEW, number: 1202, status: 'failure' },
  openPending: { ...BASE_OPEN_REVIEW, number: 1203, status: 'pending' },
  openActionRequired: {
    ...BASE_OPEN_REVIEW,
    number: 1204,
    status: 'pending',
    checksSummary: {
      state: 'pending',
      total: 3,
      passed: 2,
      failed: 0,
      pending: 1,
      neutral: 0,
      actionRequired: 1
    }
  },
  openCancelled: {
    ...BASE_OPEN_REVIEW,
    number: 1205,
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
  },
  openNeutral: { ...BASE_OPEN_REVIEW, number: 1206, status: 'neutral' },
  draftFailure: { ...BASE_OPEN_REVIEW, number: 1207, state: 'draft', status: 'failure' },
  draftSuccess: { ...BASE_OPEN_REVIEW, number: 1208, state: 'draft', status: 'success' },
  merged: { ...BASE_OPEN_REVIEW, number: 1209, state: 'merged', status: 'success' },
  closed: { ...BASE_OPEN_REVIEW, number: 1210, state: 'closed', status: 'failure' },
  gitlabOpenFailure: {
    ...BASE_OPEN_REVIEW,
    provider: 'gitlab',
    number: 1211,
    state: 'open',
    status: 'failure'
  },
  bitbucketOpenFailure: {
    ...BASE_OPEN_REVIEW,
    provider: 'bitbucket',
    number: 1212,
    state: 'open',
    status: 'failure'
  }
} satisfies Record<string, HostedReviewInfo>

export type HostedReviewFixtureKey = keyof typeof FIXTURE_HOSTED_REVIEWS

export const PR_REVIEW_STATE_KEYS: HostedReviewFixtureKey[] = [
  'openSuccess',
  'openFailure',
  'openPending',
  'openActionRequired',
  'openCancelled',
  'openNeutral',
  'draftFailure',
  'draftSuccess',
  'merged',
  'closed',
  'gitlabOpenFailure',
  'bitbucketOpenFailure'
]

const FIXTURE_HOSTED_REVIEWS_BY_KEY = new Map<string, HostedReviewInfo>(
  Object.entries(FIXTURE_HOSTED_REVIEWS)
)

export function hostedReviewFor(review: string | null | undefined): HostedReviewInfo | null {
  if (!review) {
    return null
  }
  return FIXTURE_HOSTED_REVIEWS_BY_KEY.get(review) ?? null
}

const SUBJECTS = [
  'Show the bots introduction card',
  'Cover the empty state in a fixture',
  'Test the empty state copy',
  'Add the bots entry point',
  'Shorten the card title',
  'Drop the old pitch text',
  'Use the shared card shell',
  'Name the onboarding steps',
  'Split the bots store',
  'Cache the bot list',
  'Trim the card shadow',
  'Wire the pitch analytics',
  'Guard the onboarding flag',
  'Fix the dismiss focus',
  'Tidy the fixture data',
  'Share the bot avatar',
  'Load the card copy once',
  'Move the bots section up',
  'Lazy load bot icons',
  'Fix the narrow card',
  'Test the dismiss flow',
  'Keep the card on reload',
  'Respect the bots setting',
  'Start the bots onboarding'
]
const MINUTE = 60_000

export function fixtureHistoryItems(count: number): GitHistoryItem[] {
  const ages = [1, 12, 60]
  return Array.from({ length: count }, (_, index) => {
    const id = (0x3a91c00 + index * 7919).toString(16).padEnd(40, '0')
    const subject = SUBJECTS[index % SUBJECTS.length]
    return {
      id,
      displayId: id.slice(0, 7),
      parentIds: [],
      subject,
      message: subject,
      author: 'Sam Rivera',
      timestamp: Date.now() - (ages[index] ?? (index - 1) * 60) * MINUTE
    }
  })
}

export const FIXTURE_COMMITTED_FILES: GitStatusEntry[] = [
  { path: 'src/bots/sidebar-bots-card-pitch.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/bots/SidebarBotsEmptyState.fixture.tsx', status: 'added', area: 'unstaged' },
  { path: 'src/bots/SidebarBotsEmptyState.test.tsx', status: 'modified', area: 'unstaged' },
  { path: 'src/bots/SidebarBotsEmptyState.tsx', status: 'modified', area: 'unstaged' }
]

export function fixtureHistoryPage(
  scenario: { noBase?: boolean; detached?: boolean; behind?: number },
  items: GitHistoryItem[]
): GitHistoryResult {
  return {
    items,
    currentRef: { id: 'refs/heads/feature', name: 'feature', revision: 'h1' },
    branch:
      scenario.noBase || scenario.detached
        ? undefined
        : {
            baseRef: { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'b1' },
            ahead: items.length,
            behind: scenario.behind ?? 0,
            unpushed: items.length
          },
    hasIncomingChanges: false,
    hasOutgoingChanges: false,
    hasMore: items.length >= 50,
    limit: 50
  }
}

export function FixtureSections({
  changes,
  committed,
  committedLabel,
  viewMode
}: {
  changes: GitStatusEntry[]
  committed: GitStatusEntry[] | null
  committedLabel: string
  viewMode: SourceControlViewMode
}) {
  return (
    <>
      {changes.length > 0 ? (
        <>
          <SectionHeader
            label="Changes"
            count={changes.length}
            isCollapsed={false}
            onToggle={() => {}}
          />
          <FixtureFileRows files={changes} viewMode={viewMode} />
        </>
      ) : null}
      {committed && committed.length > 0 ? (
        <>
          <SectionHeader
            label={committedLabel}
            count={committed.length}
            isCollapsed={false}
            onToggle={() => {}}
          />
          <FixtureFileRows files={committed} viewMode={viewMode} />
        </>
      ) : null}
    </>
  )
}
