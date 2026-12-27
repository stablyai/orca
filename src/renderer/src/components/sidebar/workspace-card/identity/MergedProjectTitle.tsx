import React, { createContext, useContext } from 'react'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { stopNestedWorktreeCardBubble } from '../../worktree-list/rows/header-event-guards'
import { useWorktreeCardRolledUpUnread } from '../surface/worktree-card-title-status'
import { WorktreeTitleInlineRename } from './WorktreeTitleInlineRename'

export type MergedProjectParts = {
  mark: React.ReactNode
  /** The project header's fork and scan-failure marks. */
  notices: React.ReactNode
  actions: React.ReactNode
}

/** Supplied by the list, so header state re-renders these parts and not the memoized card. */
export const MergedProjectContext = createContext<MergedProjectParts | null>(null)

const plainTitle = (title: React.ReactElement): React.ReactElement => title

/** Compact tree: a project's name, then its only workspace's branch in muted text. */
export function MergedProjectTitle({
  card,
  label
}: {
  card: WorktreeCardController
  label: string
}): React.JSX.Element {
  const project = useContext(MergedProjectContext)
  const rolledUpUnread = useWorktreeCardRolledUpUnread()
  const branch = card.cardProps.includes('branch') ? card.identityDisplay : null
  return (
    <>
      {project?.mark}
      <span dir="auto" className="min-w-0 truncate text-[13px] leading-5 font-semibold">
        {label}
      </span>
      <WorktreeTitleInlineRename
        displayName={branch || card.visibleCardTitle}
        renameFrom={card.worktree.displayName}
        disabled={card.isDeleting || card.affiliateListMode}
        showUnreadEmphasis={card.showUnreadEmphasis || rolledUpUnread}
        className="shrink-[4] text-2xs leading-5 text-muted-foreground"
        editingClassName="flex-1"
        titleWrapper={plainTitle}
        onEditingChange={card.setTitleRenaming}
        onRename={card.handleRenameTitle}
        beginEditing={!card.affiliateListMode && card.shouldBeginRename}
        onBeginEditingConsumed={() => card.setRenamingWorktreeId(null)}
      />
      {project?.notices}
    </>
  )
}

/** The row's status, whose time gives way to the project's buttons on hover or focus. */
export function MergedProjectEnd({ children }: { children: React.ReactNode }): React.JSX.Element {
  const project = useContext(MergedProjectContext)
  return (
    <>
      <span className="contents can-hover:group-hover/project-row:[&_[data-worktree-card-slot=time]]:hidden can-hover:group-has-[[data-repo-header-actions]_:focus-visible]/project-row:[&_[data-worktree-card-slot=time]]:hidden">
        {children}
      </span>
      {project?.actions ? (
        // Why the stops: a press in a button's menu bubbles here through its portal and would open the workspace.
        <span
          data-repo-header-actions=""
          data-worktree-card-identity-indicator=""
          className="-mr-1 flex shrink-0 items-center gap-0.5 can-hover:w-0 can-hover:overflow-hidden can-hover:opacity-0 can-hover:group-hover/project-row:w-auto can-hover:group-hover/project-row:opacity-100 can-hover:has-[:focus-visible]:w-auto can-hover:has-[:focus-visible]:opacity-100 can-hover:has-[button[aria-expanded=true]]:w-auto can-hover:has-[button[aria-expanded=true]]:opacity-100"
          onClick={stopNestedWorktreeCardBubble}
          onDoubleClick={stopNestedWorktreeCardBubble}
          onPointerDown={stopNestedWorktreeCardBubble}
          onKeyDown={stopNestedWorktreeCardBubble}
          onContextMenu={stopNestedWorktreeCardBubble}
        >
          {project.actions}
        </span>
      ) : null}
    </>
  )
}
