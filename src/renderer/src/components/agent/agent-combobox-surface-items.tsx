import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { resolveAgentMenuSelection } from '@/lib/agent-session/launch/routing/agent-menu-selection'

/** The "+" menu's rows in the picker: a chat row picks the chat, its terminal button the CLI. */
export type AgentComboboxSurfaceRows = {
  model: NewTabAgentMenuModel
  /** The user's explicit pick for the selected agent; absent follows the agent's own row. */
  surface?: AgentLaunchSurface
  selection: ReturnType<typeof resolveAgentMenuSelection>
  contextKey?: string
  onPick: (agent: TuiAgent, surface: AgentLaunchSurface) => void
}
