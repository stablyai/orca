import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { TabCreateEntryArgs } from './tab-create-entry-action'
import type { TabAgentLaunchOption } from './tab-agent-launch-options'
import type { TabCreateMenuOption } from '../create-menu/tab-create-menu-options'

export type TabBarCreateEntryProps = {
  agentPickerEntries?: readonly AgentPickerEntry[]
  agentOptions?: readonly TabAgentLaunchOption[]
  excludedTabId?: string | null
  groupId: string
  menuOpen: boolean
  menuOptions?: readonly TabCreateMenuOption[]
  /** Finds what exists and creates nothing: no pages and no new files. */
  opensOnly?: boolean
  onDidOpenEntry?: () => void
  /** Legacy agent-only callback for callers that do not project surfaces. */
  onLaunchAgent?: (agent: TabAgentLaunchOption['agent']) => void
  onLaunchAgentOption?: (option: TabAgentLaunchOption) => boolean | void | Promise<boolean>
  onOpenDefaultTerminal?: () => void
  onOpenEntry?: (args: TabCreateEntryArgs) => Promise<void>
  onQueryChange?: (query: string) => void
  /** Runs after the menu closes, so the tab jumped to actually takes focus. */
  onQueueSwitchFocus?: (focus: () => void) => void
  onSelectMenuOption?: (option: TabCreateMenuOption) => void
  /** The host is still connecting, so options that open a terminal wait. */
  terminalPending?: boolean
  worktreeId: string
}
