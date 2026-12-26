import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerInventorySource } from '../../agent/agent-picker-inventory-source'
import type { TabAgentLaunchOption } from '../create-entry/tab-agent-launch-options'
import type { useTabAgentMenuLaunch } from '../../agent/launch-menu/AgentMenuItems'
import type { TabCreateMenuOption } from './tab-create-menu-options'
import type { WindowsShellMenuEntry } from './tab-bar-windows-shell-options'
import type { BuiltInWindowsTerminalShell } from '../../../../../shared/shell/launch/windows-terminal-shell'

export type TabBarCreateMenuController = {
  agentMenu: NewTabAgentMenuModel
  /** Read through `useAgentPickerInventoryEntries` in the component that renders the entries. */
  agentPickerInventory: AgentPickerInventorySource
  selectPickerAgent: (agent: AgentPickerEntry['agent']) => void
  launchAgentRow: ReturnType<typeof useTabAgentMenuLaunch>
  setCreateMenuQuery: (query: string) => void
  createMenuOptions: TabCreateMenuOption[]
  windowsShellEntries: WindowsShellMenuEntry[] | undefined
  /** What a shell entry's pick sends to the terminal create. */
  shellLaunchTarget: (shell: BuiltInWindowsTerminalShell) => string
  handleSelectCreateMenuOption: (option: TabCreateMenuOption) => void
  launchAgentFromNewTabEntry: (option: TabAgentLaunchOption) => boolean | Promise<boolean>
  showStaticCreateMenuItems: boolean
  /** Absent where Claude can't start a cloud session: no Claude on the host, or no Git repository. */
  onNewClaudeCloudSession: (() => void) | undefined
}
