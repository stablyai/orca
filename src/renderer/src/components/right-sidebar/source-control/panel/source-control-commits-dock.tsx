import type React from 'react'
import { GitHistoryPanel } from '../sync/git-history-panel'
import type { GitGraphSupport } from '../sync/git-graph-open-button'
import type { SourceControlRowOpenEvent } from '../listing/split-open'
import type { SourceControlPanelReadyProps } from './panel-props'
import { useSourceControlScope } from './worktree-scope'

export function SourceControlCommitsDock({
  currentWorktreeId,
  model,
  graphSupport,
  onOpenGitGraph
}: Pick<SourceControlPanelReadyProps, 'currentWorktreeId' | 'model'> & {
  graphSupport?: GitGraphSupport
  onOpenGitGraph?: (event?: SourceControlRowOpenEvent) => void
}): React.JSX.Element | null {
  const {
    collapsedSections,
    gitHistoryState,
    handleCommitAction,
    isGitHistoryVisible,
    loadCommitFiles,
    openCommitFile,
    openHistoryCommitDiff,
    refreshGitHistory,
    toggleSection
  } = model
  // Folder sections sit in cards, so the dock matches the card instead of the sidebar.
  const dockBackground = useSourceControlScope() ? 'bg-card/95' : 'bg-sidebar/95'

  if (!isGitHistoryVisible || !graphSupport) {
    return null
  }

  return (
    // Dock history as reference context while the rest of the pane scrolls.
    <div
      className={`sticky bottom-0 z-10 mt-auto shrink-0 border-t border-border ${dockBackground} backdrop-blur-sm`}
    >
      <GitHistoryPanel
        worktreeId={currentWorktreeId}
        state={gitHistoryState}
        graphSupport={graphSupport}
        collapsed={collapsedSections.has('history')}
        onToggle={() => toggleSection('history')}
        onRefresh={() => void refreshGitHistory({ wakeWslDistro: true })}
        onOpenCommit={(item) => void openHistoryCommitDiff(item)}
        onLoadCommitFiles={loadCommitFiles}
        onOpenCommitFile={openCommitFile}
        onCommitAction={handleCommitAction}
        onOpenGitGraph={onOpenGitGraph}
      />
    </div>
  )
}
