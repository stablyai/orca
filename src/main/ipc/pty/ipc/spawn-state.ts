import type { EarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import type { PtySpawnSizeSeed } from '../spawn/spawn-size-seed'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import type { StartupCwdFallback } from '../../../../shared/shell/launch/startup-cwd-fallback'
import type { PtyRegistrationClaim } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import type { PaneSpawnOperation } from '../pane/pane-spawn-operation'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  CodexPaneAccountRecord,
  CodexPaneHomeRoute
} from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type {
  AntigravityTerminalAccountNotice,
  SleepingAgentLaunchConfig
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ResumeSpawnAdmission } from '../../../pty/host-env/saved-resume-admission'
import type { PtyStartAdmission } from '../../../pty/host-env/spawn-cwd'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { type PtySpawnTiming, createPtySpawnTiming } from '../spawn/pty-spawn-timing'
import { noCodexResumeLaunch, type CodexResumeLaunch } from '../../../pty/host-env/codex-resume'
import type { StablePaneOwner } from '../pane/stable-owner'
import type { PaneSpawnReservation } from '../pane/spawn-reservation'
import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import { localProvider } from '../../../providers/pty/registry'
import type { AdoptStablePaneResult, PtySpawnIpcArgs, PtySpawnIpcDeps } from '../spawn/spawn-types'
import type { PaneAgentLaunch } from '../../../agent-launch/pane-agent-launch-lifecycle'
import type { TerminalCreateOptions } from '../../../runtime/terminal/launch/terminal-create-options'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import { readLaunchSessionOptions } from '../../../../shared/agent-launch/startup/launch-session-options'

export type PtyIpcSpawnState = {
  deps: PtySpawnIpcDeps
  args: PtySpawnIpcArgs
  spawnTiming: PtySpawnTiming
  codexHomeLaunchStartedAt: Date | undefined
  codexHomeLaunchStartedSequence: number | undefined
  spawnRequestedAt: number
  savedCodexAccountId?: string
  reattachedCodexHomeRoutes: Map<string, CodexPaneHomeRoute | null>
  cwd: string | undefined
  prevalidatedCwd: string | undefined
  requestedCwd: string | undefined
  correctStartupCwd?: string
  startupCwdFallback: StartupCwdFallback | undefined
  earlyStablePaneOwner: StablePaneOwner | null
  earlyWorktreeId: string | undefined
  paneSpawnReservationKey: string | null
  paneSpawnReservation: PaneSpawnReservation | null
  replacedPaneOwner: ReplacedPaneOwner | null
  finishTerminalInstall: () => void
  result: PtySpawnResult
  paneSpawnOperation?: PaneSpawnOperation
  stablePaneOwner: StablePaneOwner | null
  stablePaneBindingPersisted: boolean
  rejectedRegistrationCandidate: PtySpawnResult | null
  pendingRegistrationPtyId: string | null
  pendingRegistrationClaim?: PtyRegistrationClaim
  provedSnapshotSeq: number | undefined
  earlyOutput: EarlyAttachOutput | undefined
  preparedProvisionalExecutionContext: boolean
  releaseWorktreeSpawn: (() => void) | undefined
  provider: IPtyProvider
  preAdoptedStablePane: AdoptStablePaneResult | null
  paneAgentLaunch: PaneAgentLaunch | null
  startupFollowup?: TerminalCreateOptions['startupFollowup']
  launchSessionOptions?: Readonly<Record<string, SessionOptionValue>>
  authoredAgentArgs?: string | null
  extraAgentArgs?: string
  isClaudeLaunch: boolean
  claudeAuth: ClaudeRuntimeAuthPreparation | null
  terminalRuntimeOptions: {
    shellOverride?: string
    terminalWindowsWslDistro?: string | null
  }
  isDaemonHostSpawn: boolean
  ownsNewIncarnation: boolean
  effectiveSessionId: string | undefined
  effectiveSessionAppId: string | undefined
  expectedWslDistro: string | null
  gitBashAvailable?: boolean
  wslHoldReadAnchor: number | undefined
  baseEnv: Record<string, string> | undefined
  effectiveLaunchConfig: SleepingAgentLaunchConfig | undefined
  preAllocatedHandle: string | null
  /** Leader handle this spawn allocated Agent Teams state for; must be released if the spawn is abandoned. */
  agentTeamsLeaderHandle: string | null
  requestedAgentTeamsPath: string | undefined
  agentTeamsEnvToDelete: string[] | undefined
  stablePaneKey: string | null
  verifiedLeafId: string | null
  metadataLeafId: string | null
  metadataPaneKey: string | null
  legacySpawnPaneKey: { tabId: string; numericPaneId: string; paneKey: string } | null
  opaqueRemintedSpawnPaneKey: string | null
  migrationUnsupportedPaneKey: string | null
  reservationPaneKey: string | null
  validatedPaneKey: string | null
  validatedLeafId: string | null
  effectiveShellOverride: string | undefined
  nativeWindowsConptySpawn: boolean
  codexSelectionTarget: CodexAccountSelectionTarget
  codexResumeLaunch: CodexResumeLaunch
  antigravityAccountNotice: AntigravityTerminalAccountNotice | undefined
  antigravityLaunchAccountId?: string
  antigravityLaunchSelectionRevision?: number
  /** The host's verdict on the spawn's resume; a refused one starts the pane's plain shell. */
  resumeAdmission: ResumeSpawnAdmission | null
  startAdmission?: PtyStartAdmission
  launchCommand: string | undefined
  /** What the host's MCP server list gave the pane, recorded at commit. */
  terminalMcp?: TerminalMcpPaneLaunch | null
  env: Record<string, string> | undefined
  selectedCodexHomePath: string | null
  codexLaunchAccount: CodexPaneAccountRecord | null
  spawnEnv: Record<string, string> | undefined
  spawnOptions: PtySpawnOptions
  applyTeamRules?: (spawnOptions: PtySpawnOptions) => void
  combinedEnvToDelete: string[] | undefined
  skipCodexHomeEnv: boolean
  stripInheritedOrcaCodexHome: boolean
  validateCodexResumeDispatch?: () => void
  codexResumeHomeSelected: boolean
  provisionalPtySize: PtySpawnSizeSeed | undefined
  initiallyHidden: boolean
  preSpawnHiddenMarkId: string | null
  deferredStartupPromise?: Promise<void>
}

export function createPtyIpcSpawnState(
  deps: PtySpawnIpcDeps,
  args: PtySpawnIpcArgs
): PtyIpcSpawnState {
  return {
    deps,
    args,
    spawnTiming: createPtySpawnTiming(),
    codexHomeLaunchStartedAt: undefined,
    codexHomeLaunchStartedSequence: undefined,
    spawnRequestedAt: Date.now(),
    reattachedCodexHomeRoutes: new Map(),
    cwd: undefined,
    prevalidatedCwd: undefined,
    requestedCwd: undefined,
    startupCwdFallback: undefined,
    earlyStablePaneOwner: null,
    earlyWorktreeId: undefined,
    paneSpawnReservationKey: null,
    paneSpawnReservation: null,
    replacedPaneOwner: null,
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
    provider: localProvider,
    preAdoptedStablePane: null,
    paneAgentLaunch: null,
    // A main-planned launch sets its own; a renderer-built command names the options it applied.
    ...(args.agentLaunch === undefined && args.command
      ? {
          launchSessionOptions: readLaunchSessionOptions(args.launchSessionOptions),
          ...(typeof args.authoredAgentArgs === 'string' || args.authoredAgentArgs === null
            ? { authoredAgentArgs: args.authoredAgentArgs }
            : {})
        }
      : {}),
    isClaudeLaunch: false,
    claudeAuth: null,
    terminalRuntimeOptions: {},
    isDaemonHostSpawn: false,
    ownsNewIncarnation: false,
    effectiveSessionId: undefined,
    effectiveSessionAppId: undefined,
    expectedWslDistro: null,
    wslHoldReadAnchor: undefined,
    baseEnv: undefined,
    effectiveLaunchConfig: undefined,
    preAllocatedHandle: null,
    agentTeamsLeaderHandle: null,
    requestedAgentTeamsPath: undefined,
    agentTeamsEnvToDelete: undefined,
    stablePaneKey: null,
    verifiedLeafId: null,
    metadataLeafId: null,
    metadataPaneKey: null,
    legacySpawnPaneKey: null,
    opaqueRemintedSpawnPaneKey: null,
    migrationUnsupportedPaneKey: null,
    reservationPaneKey: null,
    validatedPaneKey: null,
    validatedLeafId: null,
    effectiveShellOverride: undefined,
    nativeWindowsConptySpawn: false,
    codexSelectionTarget: { runtime: 'host' },
    codexResumeLaunch: noCodexResumeLaunch(undefined),
    antigravityAccountNotice: undefined,
    resumeAdmission: null,
    launchCommand: undefined,
    env: undefined,
    selectedCodexHomePath: null,
    codexLaunchAccount: null,
    spawnEnv: undefined,
    spawnOptions: { cols: args.cols, rows: args.rows },
    combinedEnvToDelete: undefined,
    skipCodexHomeEnv: false,
    stripInheritedOrcaCodexHome: false,
    codexResumeHomeSelected: false,
    provisionalPtySize: undefined,
    initiallyHidden: false,
    preSpawnHiddenMarkId: null
  }
}
