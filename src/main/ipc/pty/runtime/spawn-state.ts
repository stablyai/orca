import type { CodexResumeLaunch } from '../../../pty/host-env/codex-resume'
import type { EarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import type { TerminalViewAttributes } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import type { PtySpawnSizeSeed } from '../spawn/spawn-size-seed'
import type { PtySpawnOutcome } from '../spawn/spawn-outcome'
import type { PtyRegistrationClaim } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import type { PaneSpawnOperation } from '../pane/pane-spawn-operation'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { SpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type {
  IPtyProvider,
  PtyHistorySeed,
  PtySpawnOptions
} from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  CodexPaneAccountRecord,
  CodexPaneHomeRoute
} from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import type { StablePaneOwner } from '../pane/stable-owner'
import type { PaneSpawnReservation } from '../pane/spawn-reservation'
import type { AdoptStablePaneResult } from '../spawn/spawn-types'
import type { PtyBindingSourceExpectation } from '../../../persistence/loading-store/terminal-bindings/pty-binding-refusals'
import type { TerminalPanePlacement } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-placement'
import type { ResumeSpawnAdmission } from '../../../pty/host-env/saved-resume-admission'
import type { PtyStartAdmission } from '../../../pty/host-env/spawn-cwd'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AntigravityTerminalAccountNotice,
  SleepingAgentLaunchConfig,
  AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { StartupCommandDelivery } from '../../../../shared/agent-launch/startup/codex-startup-delivery'
import type {
  AgentSessionExecutionClaim,
  AgentSessionSurfaceBinding
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { localProvider } from '../../../providers/pty/registry'
import type { PaneResumeOutcome } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { StartupCwdFallback } from '../../../../shared/shell/launch/startup-cwd-fallback'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TerminalWorkspaceLaunchScope } from '../../../runtime/orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

export type RuntimePtySpawnState = {
  deps: PtyRuntimeControllerDeps
  args: RuntimePtySpawnArgs
  codexHomeLaunchStartedAt: Date | undefined
  codexHomeLaunchStartedSequence: number | undefined
  spawnRequestedAt: number
  preAdoptedStablePane: AdoptStablePaneResult | null
  savedCodexAccountId?: string
  reattachedCodexHomeRoutes: Map<string, CodexPaneHomeRoute | null>
  cwd: string | undefined
  requestedCwd: string | undefined
  prevalidatedCwd: string | undefined
  startupCwdFallback: StartupCwdFallback | undefined
  correctStartupCwd?: string
  provider: IPtyProvider
  isClaudeLaunch: boolean
  terminalRuntimeOptions: { shellOverride?: string; terminalWindowsWslDistro?: string | null }
  daemonShellOverride: string | undefined
  isDaemonHostSpawn: boolean
  callerRequestedSessionId: string | undefined
  requestedSessionId: string | undefined
  sessionId: string | undefined
  effectiveSessionAppId: string | undefined
  ownsNewIncarnation: boolean
  expectedWslDistro: string | null
  gitBashAvailable?: boolean
  wslHoldReadAnchor: number | undefined
  /** The host's verdict on the spawn's resume; a refused one starts the pane's plain shell. */
  resumeAdmission: ResumeSpawnAdmission | null
  startAdmission?: PtyStartAdmission
  codexSelectionTarget: CodexAccountSelectionTarget
  antigravityAccountNotice: AntigravityTerminalAccountNotice | undefined
  antigravityLaunchAccountId?: string
  antigravityLaunchSelectionRevision?: number
  launchCommand: string | undefined
  /** What the host's MCP server list gave the pane, recorded at commit. */
  terminalMcp?: TerminalMcpPaneLaunch | null
  claudeAuth: ClaudeRuntimeAuthPreparation | null
  shouldPersistHostSessionBinding: boolean
  hostSessionBinding:
    | {
        store: NonNullable<PtyRuntimeControllerDeps['store']>
        worktreeId: string
        tabId: string
        leafId: string
        expectedSourceBinding?: PtyBindingSourceExpectation
        placement?: TerminalPanePlacement
      }
    | undefined
  env: Record<string, string> | undefined
  requestedAgentTeamsPath: string | undefined
  selectedCodexHomePath: string | null
  codexLaunchAccount: CodexPaneAccountRecord | null
  codexResumeHomeSelected: boolean
  codexResumeLaunch?: CodexResumeLaunch
  agentResumeUnavailable: boolean
  codexResumeArgvDropped: boolean
  /** The dropped resume owes the user a notice: the pane runs a fresh session. */
  codexResumeUnavailable: boolean
  skipCodexHomeEnv: boolean
  stripInheritedOrcaCodexHome: boolean
  validateCodexResumeDispatch?: () => void
  spawnOptions: PtySpawnOptions
  applyTeamRules?: (spawnOptions: PtySpawnOptions) => void
  provisionalPtySize: PtySpawnSizeSeed | undefined
  materializedPaneKey: string | null
  metadataLeafId: string | null
  metadataPaneKey: string | null
  spawnIdentityPaneKey: string | null
  paneSpawnReservationKey: string | null
  paneSpawnReservation: PaneSpawnReservation | null
  finishTerminalInstall: () => void
  result: PtySpawnResult & {
    stablePaneOwner?: { handle: string; tabId: string; leafId: string }
    agentSessionEnsure?: unknown
  }
  stablePaneOwner: StablePaneOwner | null
  /** A dead pane binding kept for the fresh bind to swap. */
  replacedPaneOwner?: ReplacedPaneOwner | null
  stablePaneBindingPersisted: boolean
  rejectedRegistrationCandidate: PtySpawnResult | null
  pendingRegistrationPtyId: string | null
  pendingRegistrationClaim?: PtyRegistrationClaim
  provedSnapshotSeq: number | undefined
  earlyOutput: EarlyAttachOutput | undefined
  preparedProvisionalExecutionContext: boolean
  releaseWorktreeSpawn: (() => void) | undefined
  reportPtySpawnCommitted: () => void
  preSpawnHiddenMarkId: string | null
}

export type RuntimePtySpawnArgs = {
  resolvedWorkspace?: TerminalWorkspaceLaunchScope
  cols: number
  rows: number
  /** The grid is a default nothing measured; the pane must not save it. */
  startGridUnmeasured?: true
  cwd?: string
  command?: string
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  launchConfig?: SleepingAgentLaunchConfig
  /** Options `command` applies, recorded for the process once it commits. */
  appliedSessionOptions?: Readonly<Record<string, SessionOptionValue>>
  launchToken?: string
  commandDelivery?: 'renderer' | 'provider'
  startupCommandDelivery?: StartupCommandDelivery
  telemetry?: {
    agent_kind?: unknown
    launch_source?: unknown
    request_kind?: unknown
  }
  env?: Record<string, string>
  envToDelete?: string[]
  /** `--account`: the managed host Claude account this launch must run on. */
  claudeAccountId?: string
  /** The launch config's recorded account (or ACTIVE_CLAUDE_ACCOUNT); the project default applies below it. */
  launchConfigClaudeAccountId?: string
  resumeProviderSession?: AgentProviderSessionMetadata
  /** `saved`: built from a pane's saved facts, which the host refuses for a chat's conversation. */
  resumeOrigin?: 'saved'
  /** The user's own act (a CLI command, a paired client's create, a launch); without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  connectionId?: string | null
  worktreeId?: string
  preAllocatedHandle?: string
  tabId?: string
  leafId?: string
  sessionId?: string
  shellOverride?: string
  /** Planned command quoting determines the PTY runtime shell. */
  launchRuntime?: AgentLaunchRuntime
  isNewSession?: boolean
  historySeed?: PtyHistorySeed
  /** No renderer view exists at spawn; main owns delivery and query replies until one mounts. */
  initiallyHidden?: boolean
  persistHostSessionBinding?: boolean
  expectedSourceBinding?: PtyBindingSourceExpectation
  placement?: TerminalPanePlacement
  terminalKittyKeyboardProtocol?: boolean
  terminalColorQueryReplies?: { foreground?: string; background?: string }
  /** A paired launcher's theme: its PTY answers OSC 10/11 with it over the host-wide theme. */
  launcherColorQueryReplies?: { foreground?: string; background?: string }
  /** That launcher's palette and cursor, so its PTY's OSC 4/12 agree with its OSC 10/11. */
  launcherViewAttributes?: TerminalViewAttributes
  /** The launcher's paired device id, whose current theme the PTY's owner answers with. */
  launcherColorKey?: string
  agentSessionEnsure?: {
    claim: AgentSessionExecutionClaim
    surface: AgentSessionSurfaceBinding
  }
  agentSessionCreateOperationId?: string
  spawnIntent?: SpawnIntent
  signal?: AbortSignal
  refuseSleptWorktree?: boolean
  onPtySpawnCommitted?: () => void
  assertManualResume?: () => void
  /** Right before the provider spawn; a throw refuses the start. */
  onBeforeProviderSpawn?: () => void
  /** Publish fresh resume outcome before writing its pane binding. */
  onResumeOutcome?: (ptyId: string, outcome: PaneResumeOutcome) => void
  paneSpawnOperation?: PaneSpawnOperation
  adoptedStablePane?: {
    operation?: PaneSpawnOperation
    outcome?: PtySpawnOutcome
    result: PtySpawnResult
    owner: {
      handle?: string
      tabId: string
      leafId: string
      ptyId: string
      incarnationId?: string
    }
    materialized?: true
  }
}

const runtimeWindowsFallbackSpawns = new WeakSet<RuntimePtySpawnState>()
export const markRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): void =>
  void runtimeWindowsFallbackSpawns.add(ctx)
export const takeRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): boolean =>
  runtimeWindowsFallbackSpawns.delete(ctx)

export function createRuntimePtySpawnState(
  deps: PtyRuntimeControllerDeps,
  args: RuntimePtySpawnArgs
): RuntimePtySpawnState {
  return {
    deps,
    args,
    codexHomeLaunchStartedAt: undefined,
    codexHomeLaunchStartedSequence: undefined,
    spawnRequestedAt: Date.now(),
    preAdoptedStablePane: null,
    reattachedCodexHomeRoutes: new Map(),
    cwd: undefined,
    requestedCwd: undefined,
    prevalidatedCwd: undefined,
    startupCwdFallback: undefined,
    provider: localProvider,
    isClaudeLaunch: false,
    terminalRuntimeOptions: {},
    daemonShellOverride: undefined,
    isDaemonHostSpawn: false,
    callerRequestedSessionId: undefined,
    requestedSessionId: undefined,
    sessionId: undefined,
    effectiveSessionAppId: undefined,
    ownsNewIncarnation: false,
    expectedWslDistro: null,
    wslHoldReadAnchor: undefined,
    resumeAdmission: null,
    codexSelectionTarget: { runtime: 'host' },
    antigravityAccountNotice: undefined,
    launchCommand: undefined,
    claudeAuth: null,
    shouldPersistHostSessionBinding: false,
    hostSessionBinding: undefined,
    env: undefined,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    codexLaunchAccount: null,
    codexResumeHomeSelected: false,
    agentResumeUnavailable: false,
    codexResumeArgvDropped: false,
    codexResumeUnavailable: false,
    skipCodexHomeEnv: false,
    stripInheritedOrcaCodexHome: false,
    spawnOptions: { cols: args.cols, rows: args.rows },
    provisionalPtySize: undefined,
    materializedPaneKey: null,
    metadataLeafId: null,
    metadataPaneKey: null,
    spawnIdentityPaneKey: null,
    paneSpawnReservationKey: null,
    paneSpawnReservation: null,
    finishTerminalInstall: () => {},
    result: { id: '' },
    stablePaneOwner: null,
    stablePaneBindingPersisted: false,
    rejectedRegistrationCandidate: null,
    pendingRegistrationPtyId: null,
    provedSnapshotSeq: undefined,
    earlyOutput: undefined,
    preparedProvisionalExecutionContext: false,
    releaseWorktreeSpawn: undefined,
    reportPtySpawnCommitted: () => {},
    preSpawnHiddenMarkId: null
  }
}

/** Default-deny: a main-side start is background unless its caller names the user's act; an adopted pane starts nothing. */
export function isRuntimeWslBackgroundStart(ctx: RuntimePtySpawnState): boolean {
  return !ctx.preAdoptedStablePane && ctx.args.wslUserAct !== true
}
