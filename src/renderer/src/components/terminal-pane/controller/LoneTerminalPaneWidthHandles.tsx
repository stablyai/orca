import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  DEFAULT_SINGLE_PANE_MAX_WIDTH,
  TerminalSinglePaneWidthHandles
} from '../TerminalSinglePaneWidthHandles'
import type { TerminalPaneGroups } from './terminal-pane-groups'

/** Width handles for the capped lone terminal pane; renders nothing once the tab area is split. */
export function LoneTerminalPaneWidthHandles({
  groups
}: {
  groups: TerminalPaneGroups
}): React.JSX.Element | null {
  const { worktreeId } = groups.tabSurface
  const { containerRef, paneCount } = groups.paneHost
  const { effectiveChatViewMode } = groups.chat
  const { settings } = groups.config
  const { terminalContentVisible, terminalDividerStyle } = groups.appearance
  const { activePaneIsChatLeaf } = groups.chatView
  const singlePaneMaxWidth = settings?.terminalSinglePaneMaxWidth ?? DEFAULT_SINGLE_PANE_MAX_WIDTH
  // Same predicate WorktreeSplitSurface uses; its effective-layout fallback can only
  // produce a leaf (split-group-mount.ts:7-23), so reading the raw map agrees. Read
  // here rather than threaded: this component is three prop hops from the layout owner.
  const tabAreaUnsplit = useAppStoreEntry('layoutByWorktree', worktreeId)?.type !== 'split'
  if (
    singlePaneMaxWidth <= 0 ||
    !tabAreaUnsplit ||
    paneCount !== 1 ||
    !terminalContentVisible ||
    (effectiveChatViewMode && activePaneIsChatLeaf)
  ) {
    return null
  }
  return (
    <TerminalSinglePaneWidthHandles
      containerRef={containerRef}
      maxWidth={singlePaneMaxWidth}
      dividerStyle={terminalDividerStyle}
      onCommit={(value) => appStoreActions.updateSettings({ terminalSinglePaneMaxWidth: value })}
    />
  )
}
