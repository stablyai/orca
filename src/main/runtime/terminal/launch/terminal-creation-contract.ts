import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AgentLaunchedTabTracker } from '../../session-tabs/layout/agent-launched-tab-placement'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalPresentation } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalStarts } from './terminal-starts'
import type { ClaudeAgentTeamsService } from '../agent-teams/claude-agent-teams-service'
import type { TerminalLaunchRecords } from './terminal-launch-records'
import type { AgentTerminalLaunches } from './agent-terminal-launches'

export type TerminalCreationHost = {
  getPtyController(): RuntimePtyController | null
  getStore(): RuntimeStore | null
  resolveLaunchScope: ResolveTerminalLaunchScope
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getSessionSnapshot?: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  /** The tab group the workspace's window last showed active. */
  getShownGroupId(worktreeId: string): string | null | undefined
  handleForPaneSpawn(paneKey: string): string
  getWindowNotifier(worktreeId: string): RuntimeNotifier | null
  /** A create that names no workspace goes to the window's current one. */
  createInWindow(
    opts: TerminalCreateOptions,
    presentation: RuntimeTerminalPresentation | undefined
  ): Promise<RuntimeTerminalCreate>
}

export type TerminalCreationStarts = TerminalStarts & {
  launchRecords: TerminalLaunchRecords
  agentTeams: ClaudeAgentTeamsService
  agentLaunches: AgentTerminalLaunches
  workspacesAwaitingAgentTab: Set<string>
  launchedTabs?: AgentLaunchedTabTracker
}
