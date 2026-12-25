import TabBar from '@/components/tab-bar/TabBar'
import type { TabBarProps } from '@/components/tab-bar/tab-bar-props'
import { useTabGroupCreationCommands } from '@/components/tab-group/workspace-model/useTabGroupCreationCommands'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'

const EMPTY_TABS: TabBarProps['tabs'] = []
const EMPTY_EXPANDED_PANES: Record<string, boolean> = {}
// The empty panel has no tabs, so tab item handlers never fire.
const NOOP = (): void => {}

/** The empty panel has no group strip, so this "+" keeps the create menu and agent picker reachable. */
export function FloatingTerminalEmptyTabBar(): React.JSX.Element {
  const mobileEmulatorEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.mobileEmulatorEnabled !== false
  )
  // The floating ID stands in for the missing group; creation falls back to a live or new floating group.
  const commands = useTabGroupCreationCommands({
    groupId: FLOATING_TERMINAL_WORKTREE_ID,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    worktreeState: { mobileEmulatorEnabled }
  })
  return (
    <TabBar
      tabs={EMPTY_TABS}
      activeTabId={null}
      worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
      expandedPaneByTabId={EMPTY_EXPANDED_PANES}
      onActivate={NOOP}
      onClose={NOOP}
      onCloseOthers={NOOP}
      onCloseToRight={NOOP}
      onCloseToLeft={NOOP}
      onNewTerminalTab={commands.newTerminalTab}
      onNewTerminalWithShell={commands.newTerminalWithShell}
      onNewBrowserTab={commands.newBrowserTab}
      onNewSimulatorTab={commands.newSimulatorTab}
      onNewFileTab={commands.newFileTab}
      onSetCustomTitle={NOOP}
      onSetTabColor={NOOP}
      onTogglePaneExpand={NOOP}
    />
  )
}
