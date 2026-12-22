import type {
  CodexResumeLaunch,
  PrepareCodexResumeHomeArgs,
  PreparedCodexResumeHome
} from './codex-resume'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeAccountSelectionTarget } from '../../../claude-accounts/selection/runtime-selection'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexPaneHomeRoute } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import type { CodexSessionResumePreparation } from '../../../codex/history/resume/codex-session-resume-home'
import type { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'

export type BuildPtyHostEnvOptions = {
  isPackaged: boolean
  resourcesPath?: string
  userDataPath: string
  selectedCodexHomePath: string | null
  skipCodexHomeEnv?: boolean
  /** Real-home routing strips only inherited Orca-owned Codex overrides, preserving user CODEX_HOME. */
  stripInheritedOrcaCodexHome?: boolean
  /** Explicit launch command selects Pi/OMP extension targets; never infer agent identity from directories on disk. */
  launchCommand?: string
  /** Trusted agent identity for wrapped commands that cannot be recognized from text. */
  launchAgent?: TuiAgent
  /** Selected execution shell, which may differ from inherited SHELL. */
  shellPath?: string
  isWsl?: boolean
  /** WSL relay target; null selects the default distro. Read only for WSL spawns. */
  wslDistro?: string | null
  /** Loaded WSL hook relay manager when assembling a WSL PTY environment. */
  wslHookRelay?: WslHookRelayManager | null
  agentStatusHooksEnabled: boolean
  /** CLIs found on this host's PATH; a plain shell installs only these agents' plugins. */
  agentsOnPath?: ReadonlySet<TuiAgent>
  claudeSubagentNavigationEnabled?: boolean
  /** True when Claude managed settings (`disableSideloadFlags: true`) refuse Orca plugin dirs. */
  claudeSideloadRefused?: boolean
  /** Per-agent opt-out; disabled agents must not receive managed extensions. */
  disabledTuiAgents?: Iterable<unknown> | null
  networkProxySettings?: NetworkProxySettings
  /** Headless paired runtimes hand browser launches to the client-hosted Orca browser. */
  routeBrowserOpensToClient?: boolean
  /** True when this host has authenticated paired remote clients that may later attach to local terminals (#74772). */
  hasPairedRemoteClients?: boolean
  /** False when the host desktop explicitly disabled OSC 52 clipboard writes. */
  hostAllowsOsc52Clipboard?: boolean
  /** The daemon reapplies the Git credential guard after merging its inherited env, so askpass reflects the final pane env. */
  deferGitConfigGuardToDaemon?: boolean
}

export type CodexHomeLaunchContext = {
  assertHome?: (home: string | null) => void | Promise<void>
  reusePreparedLaunch?: boolean
  unavailableManagedHomePath?: string
  launchesCodex?: boolean
  /** False skips the 30-min Windows elevated-sandbox marker poll when launching a non-Codex chat. */
  pollWindowsSandboxMarker?: boolean
}

// Codex hook-trust preparation may await app-server I/O without blocking main (#16441).
export type GetSelectedCodexHomePath = (
  target?: CodexAccountSelectionTarget,
  launchEnv?: NodeJS.ProcessEnv,
  launchContext?: CodexHomeLaunchContext
) => string | null | Promise<string | null>

export type PrepareCodexSessionResume = (args: {
  providerSession: AgentProviderSessionMetadata
  target: CodexAccountSelectionTarget
  launchEnv?: NodeJS.ProcessEnv
  useSelectedAccount?: boolean
  restartProfileCheck?: {
    verifyHome: (home: string) => Promise<void>
    windowsFallback?: { ptyId: string; homeRoute?: CodexPaneHomeRoute }
  }
  accountRestart?: {
    ptyId: string
    homeRoute?: CodexPaneHomeRoute
    allowIdlePreStopCheck?: boolean
    stop: () => Promise<void>
  }
}) => Promise<CodexSessionResumePreparation | null>

export type CodexHomePtySpawnedLifecycleArgs = {
  id: string
  codexHomePath: string | null
  reattached?: boolean
  reattachedHomeRoute?: CodexPaneHomeRoute | null
  launchEnv?: NodeJS.ProcessEnv
  startedAt?: Date
  startedSequence?: number
}

let ptyLifecycleSequence = 0

export function allocatePtyLifecycleSequence(): number {
  return ++ptyLifecycleSequence
}

export type PrepareClaudeAuth = (
  target?: ClaudeAccountSelectionTarget
) => Promise<ClaudeRuntimeAuthPreparation>

export type PtySpawnCodexResumeDeps = {
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  resolveCodexResumeLaunch: (
    command: string | undefined,
    prepared: PreparedCodexResumeHome
  ) => Promise<CodexResumeLaunch>
  noCodexResumeLaunch: (command: string | undefined) => CodexResumeLaunch
  reconcileSharedRuntimeResumeHome: (
    resumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }>,
    resolveCurrent: () => string | null | Promise<string | null>
  ) => Promise<string>
  stripSequencedStartupResumeArgv: <T extends Record<string, string> | undefined>(
    env: T,
    launch: CodexResumeLaunch
  ) => T
}

export type PtySpawnHostEnv = {
  codexResumeLaunch: CodexResumeLaunch
  launchCommand: string | undefined
  /** Environment before host injection; window commits report this snapshot. */
  baseEnv: Record<string, string> | undefined
  env: Record<string, string> | undefined
  selectedCodexHomePath: string | null
  codexResumeHomeSelected: boolean
  skipCodexHomeEnv: boolean
  stripInheritedOrcaCodexHome: boolean
  validateCodexResumeDispatch?: () => void
}
