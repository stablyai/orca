import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalPresentation } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { AgentLaunchTabViewerRule } from '../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type { TerminalPaneSplitSource } from '../../../shared/feature-education/feature-education-telemetry'

export type CreateTerminalEvent = {
  requestId?: string
  worktreeId: string
  command?: string
  cwd?: string
  env?: Record<string, string>
  launchConfig?: SleepingAgentLaunchConfig
  resumeProviderSession?: AgentProviderSessionMetadata
  launchToken?: string
  launchAgent?: TuiAgent
  viewMode?: 'terminal' | 'chat'
  targetGroupId?: string
  afterTabId?: string
  shellOverride?: string
  parentSessionId?: string
  parentSessionTitle?: string
  parentSessionKeepOpen?: true
  title?: string
  ptyId?: string
  activate?: boolean
  focus?: boolean
  presentation?: RuntimeTerminalPresentation
  surfaceOwner?: false
  agentLaunchViewer?: AgentLaunchTabViewerRule
  tabId?: string
  leafId?: string
  splitFromLeafId?: string
  splitDirection?: 'horizontal' | 'vertical'
  splitTelemetrySource?: TerminalPaneSplitSource
}
