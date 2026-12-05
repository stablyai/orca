import { useState, type ReactNode } from 'react'
import {
  FOLDER_WORKTREE_CARD_CLASS,
  FolderWorktreeSectionHeader
} from '../../folder-workspaces/folder-worktree-section-header'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  buildGitStatusSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree
} from '../../../../../../shared/source-control/listing/source-control-tree'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { CommitArea } from '../commit/commit-area'
import { getSourceControlDirectoryActionPaths } from '../listing/directory-action-paths'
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
      commitIdentityPreview={null}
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
      onOpenCommitIdentitySettings={() => {}}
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
        onToggle={() => {}}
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
