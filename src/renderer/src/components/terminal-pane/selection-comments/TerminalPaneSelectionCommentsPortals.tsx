import { createPortal } from 'react-dom'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { TerminalSelectionCommentComposer } from './TerminalSelectionCommentComposer'
import { TerminalSelectionCommentMarkers } from './TerminalSelectionCommentMarkers'
import { TerminalSelectionCommentsTray } from './TerminalSelectionCommentsTray'
import { useTerminalSelectionComments } from './use-terminal-selection-comments'

type TerminalPaneSelectionCommentsPortalsProps = {
  tabSurface: TerminalPaneGroups['tabSurface']
  paneHost: TerminalPaneGroups['paneHost']
  search: TerminalPaneGroups['search']
  config: TerminalPaneGroups['config']
  paneMenu: TerminalPaneGroups['paneMenu']
  activeView: TerminalPaneGroups['activeView']
  chatView: TerminalPaneGroups['chatView']
}

function TerminalPaneSelectionCommentsPortal({
  pane,
  tabId,
  worktreeId,
  isActive,
  isVisible,
  isChatViewCovered,
  searchOpen,
  contextMenuOpen,
  managerRef,
  paneTransportsRef,
  keybindings,
  terminalShortcutPolicy
}: {
  pane: ManagedPane
  tabId: string
  worktreeId: string
  isActive: boolean
  isVisible: boolean
  isChatViewCovered: boolean
  searchOpen: boolean
  contextMenuOpen: boolean
  managerRef: TerminalPaneGroups['paneHost']['managerRef']
  paneTransportsRef: TerminalPaneGroups['paneHost']['paneTransportsRef']
  keybindings: TerminalPaneGroups['config']['keybindings']
  terminalShortcutPolicy: NonNullable<
    NonNullable<TerminalPaneGroups['config']['settings']>['terminalShortcutPolicy']
  >
}): React.ReactPortal | null {
  const vm = useTerminalSelectionComments({
    pane,
    tabId,
    worktreeId,
    isActive,
    isVisible,
    isChatViewCovered,
    searchOpen,
    contextMenuOpen,
    managerRef,
    paneTransportsRef,
    keybindings,
    terminalShortcutPolicy
  })

  if (!vm.eligible || (!vm.draft && vm.comments.length === 0)) {
    return null
  }

  const commentIndexById = new Map<string, number>()
  vm.comments.forEach((comment, index) => {
    commentIndexById.set(comment.id, index + 1)
  })
  const activeEditCommentId = vm.draft?.mode === 'edit' ? vm.draft.commentId : null

  return createPortal(
    <>
      <TerminalSelectionCommentMarkers
        markers={vm.visibleMarkers}
        commentIndexById={commentIndexById}
        activeEditCommentId={activeEditCommentId}
        onEditComment={vm.onEditComment}
      />
      {vm.draft && vm.composerPosition ? (
        <TerminalSelectionCommentComposer
          draft={vm.draft}
          position={vm.composerPosition}
          keybindings={vm.keybindings}
          terminalShortcutPolicy={vm.terminalShortcutPolicy}
          hasTerminalSelection={vm.hasTerminalSelection}
          onChange={vm.onDraftChange}
          onCommit={vm.onCommitDraft}
          onClose={vm.onCloseDraft}
          onDelete={vm.onDeleteActiveDraft}
          onCopyTerminalSelection={vm.onCopyTerminalSelection}
        />
      ) : null}
      <TerminalSelectionCommentsTray
        comments={vm.comments}
        submitting={vm.submitting}
        waitingOnPromptOrPermission={vm.waitingOnPromptOrPermission}
        onEditComment={vm.onEditComment}
        onDeleteComment={vm.onDeleteComment}
        onSendComments={vm.onSendComments}
      />
    </>,
    pane.container,
    `terminal-selection-comments-${pane.leafId}`
  )
}

export function TerminalPaneSelectionCommentsPortals({
  tabSurface,
  paneHost,
  search,
  config,
  paneMenu,
  activeView,
  chatView
}: TerminalPaneSelectionCommentsPortalsProps): React.JSX.Element | null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalSelectionCommentsEnabled === true
  )
  if (!enabled || !tabSurface.isVisible) {
    return null
  }
  const shortcutPolicy = config.settings?.terminalShortcutPolicy ?? 'orca-first'

  return (
    <>
      {activeView.managedPanes.map((pane) => (
        <TerminalPaneSelectionCommentsPortal
          key={pane.leafId}
          pane={pane}
          tabId={tabSurface.tabId}
          worktreeId={tabSurface.worktreeId}
          isActive={tabSurface.isActive && activeView.activePane?.id === pane.id}
          isVisible={tabSurface.isVisible}
          isChatViewCovered={activeView.showsChat && chatView.chatPane?.id === pane.id}
          searchOpen={search.searchOpen}
          contextMenuOpen={paneMenu.contextMenu.open}
          managerRef={paneHost.managerRef}
          paneTransportsRef={paneHost.paneTransportsRef}
          keybindings={config.keybindings}
          terminalShortcutPolicy={shortcutPolicy}
        />
      ))}
    </>
  )
}
