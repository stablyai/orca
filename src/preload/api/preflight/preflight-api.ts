import type { ZCodeInteractiveCapability } from '../../../shared/agent-launch/installation/zcode-missing-tui'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import type {
  PreflightStatus,
  RefreshAgentsResult
} from '#shared/rpc-contract/preflight/preflight-rpc-results'
export type { PreflightStatus, RefreshAgentsResult }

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
  portableBackends?: () => Promise<{ folder: string; files: string[]; skipped: number } | null>
  portableBackendVersion?: (index: number) => Promise<string | null>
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
}
