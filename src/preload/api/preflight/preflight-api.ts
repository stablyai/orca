import type { ZCodeInteractiveCapability } from '../../../shared/agent-launch/installation/zcode-missing-tui'
import type { AgentHealthProvider, AgentHealthSnapshot } from '#shared/agent-accounts/agent-health'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../../shared/shell/launch/shell-path-hydration-types'

export type PreflightStatus = {
  git: { installed: boolean }
  gh: {
    installed: boolean
    authenticated: boolean
    fromWslCache?: boolean
    authRetryAt?: number
    authTimedOut?: boolean
  }
  /** Absent on payloads predating GitLab support. */
  glab?: {
    installed: boolean
    authenticated: boolean
    fromWslCache?: boolean
    authTimedOut?: boolean
  }
  bitbucket?: { configured: boolean; authenticated: boolean; account: string | null }
  azureDevOps?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    tokenConfigured: boolean
  }
  gitea?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    baseUrlFromEnv?: boolean
    tokenConfigured: boolean
    /** The login shell was still starting, so its exports are missing here: ask again. */
    loginShellPending?: boolean
  }
}

export type RefreshAgentsResult = {
  agents: string[]
  addedPathSegments: string[]
  shellHydrationOk: boolean
  /** shell_hydrate uses the full shell PATH; sync_seed_only uses the packaged PATH seed. */
  pathSource: PathSource
  pathFailureReason: ShellHydrationFailureReason
  modelCatalogsExpired?: boolean
}

export type PreflightRuntimeContext = {
  wslDistro?: string | null
  wslDefault?: boolean
  projectRuntime?: ProjectExecutionRuntimeResolution
}

export type PreflightCheckOptions = {
  force?: boolean
  wakeWslDistro?: boolean
  reuseWslHostedCli?: boolean
}

export type PreflightApi = {
  probeAgentHealthProvider: (
    args: PreflightRuntimeContext & { provider: AgentHealthProvider }
  ) => Promise<AgentHealthSnapshot>
  check: (args?: PreflightRuntimeContext & PreflightCheckOptions) => Promise<PreflightStatus>
  /** Complete by default; background callers opt into host-owned enabled preferences. */
  detectAgents: (
    args?: PreflightRuntimeContext & {
      enabledOnly?: boolean
      wakeWslDistro?: boolean
      userInitiated?: boolean
    }
  ) => Promise<string[]>
  /** A WSL distro a background check was refused for is running now; re-ask. Desktop only. */
  onWslDistroRunning?: (callback: (distro: string) => void) => () => void
  /** Cached in main for the process lifetime. */
  zcodeInteractiveCapability: () => Promise<ZCodeInteractiveCapability>
  /** `wakeWslDistro`: a user act that may start a stopped WSL distro; background refreshes omit it. */
  refreshAgents: (
    args?: PreflightRuntimeContext & {
      enabledOnly?: boolean
      wakeWslDistro?: boolean
      userInitiated?: boolean
      backgroundPreviousAgents?: readonly string[]
    }
  ) => Promise<RefreshAgentsResult>
  detectRemoteAgents: (args: { connectionId: string }) => Promise<string[]>
  detectRemoteWindowsTerminalCapabilities: (args: { connectionId: string }) => Promise<{
    wslAvailable: boolean
    wslDistros: string[]
    pwshAvailable: boolean
    gitBashAvailable: boolean
    hostPlatform: NodeJS.Platform | null
  }>
}
