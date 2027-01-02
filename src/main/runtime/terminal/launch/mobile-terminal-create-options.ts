import type { WorktreeStartupLaunch } from '#shared/worktree/creation/launch-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  SleepingAgentLaunchConfig,
  AgentProviderSessionMetadata
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalPresentation } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { SpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import type { AgentLaunchRuntime } from '#shared/agent-launch/startup/agent-launch-runtime'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type { ExpectedCheckoutIdentity } from '../../orchestration/workers/checkout-identity'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'

/** A paired client's terminal create request. */
export type MobileTerminalCreateOptions = {
  terminalImageViewerSupported?: boolean
  afterTabId?: string
  sourceChatFork?: { sessionId: string }
  targetGroupId?: string
  command?: string
  shellOverride?: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  agent?: TuiAgent
  agentPrompt?: string
  launchConfig?: SleepingAgentLaunchConfig
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  viewMode?: 'terminal' | 'chat'
  activate?: boolean
  clientNavigationId?: string
  clientMutationId?: string
  supportsSplitGroupPlacement?: boolean
  /** A teammate's create in their agent's Home: their own workspace (`person:`) holds it, never the
   *  host's list. */
  tabList?: string
  signal?: AbortSignal
}

export type OwnedMobileTerminalCreateOptions = {
  /** A paired client's own create or tab open; without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  command?: string
  shellOverride?: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  startupFollowup?: TerminalCreateOptions['startupFollowup']
  identity?: { tabId: string; leafId: string; sessionId?: string }
  createMutation?: { clientIdentity: string; id: string }
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  viewMode?: 'terminal' | 'chat'
  targetGroupId?: string
  afterDesktopTabId?: string
  presentation?: RuntimeTerminalPresentation
  surfaceOwner?: false
  supportsSplitGroupPlacement?: boolean
  launchConfig?: SleepingAgentLaunchConfig
  appliedSessionOptions?: TerminalCreateOptions['appliedSessionOptions']
  /** A mail wake's attempt id, so main can tell the process it started. */
  launchToken?: string
  resumeProviderSession?: AgentProviderSessionMetadata
  resumeOrigin?: 'saved'
  spawnIntent?: SpawnIntent
  launchRuntime?: AgentLaunchRuntime
  signal?: AbortSignal
  refuseSleptWorktree?: boolean
  resumesSleepingRecord?: true
  reopensPane?: true
  historySeed?: PtyHistorySeed
  /** Refuse before spawning if the resolved checkout no longer matches this durable identity. */
  expectedCheckout?: ExpectedCheckoutIdentity
  manualStart?: Pick<TerminalCreateOptions, 'assertManualResume' | 'onPtySpawnCommitted'>
  /** See TerminalCreateOptions; a create that throws before it proves nothing spawned. */
  onPtySpawnDispatched?: () => void
  /** The PTY this create produced, reported before publication can fail. */
  onPtyCreated?: (ptyId: string, result: RuntimeTerminalCreate) => void
}
