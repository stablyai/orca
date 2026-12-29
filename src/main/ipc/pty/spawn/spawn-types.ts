import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { PtySpawnOutcome } from './spawn-outcome'
import type { PaneSpawnReservation } from '../pane/spawn-reservation'
import type { PaneSpawnOperation } from '../pane/pane-spawn-operation'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { StartupCommandDelivery } from '#shared/agent-launch/startup/codex-startup-delivery'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { TerminalStartupCwdMissingDirFallback } from '#shared/shell/launch/terminal-startup-cwd'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { Store } from '../../../persistence/loading-store/store'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../../pty/host-env/types'
import type { StablePaneOwner } from '../pane/stable-owner'
import type { ResolvedPtyHost } from '../../../providers/pty/registry'
import type { PtyStartAdmission } from '../../../pty/host-env/spawn-cwd'
import type { PtySpawnCodexResumeDeps } from './spawn-host-env-types'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'

export type PtySpawnIpcArgs = {
  cols: number
  rows: number
  cell?: PtyCellSize
  cwd?: string
  /** The cwd is the workspace default, so main may replace it with `worktree.startDir`. */
  useWorkspaceDefaultCwd?: boolean
  env?: Record<string, string>
  envToDelete?: string[]
  command?: string
  commandDelivery?: 'renderer' | 'provider'
  launchConfig?: SleepingAgentLaunchConfig
  resumeProviderSession?: AgentProviderSessionMetadata
  // Untyped on purpose: only `'saved'` marks a resume built from saved facts.
  resumeOrigin?: unknown
  launchToken?: unknown
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  startupCommandDelivery?: StartupCommandDelivery
  connectionId?: string | null
  worktreeId?: string
  sessionId?: string
  // A view attaches to the main-started session or starts nothing.
  attachOnlyView?: boolean
  shellOverride?: string
  projectRuntime?: ProjectExecutionRuntimeResolution
  terminalKittyKeyboardProtocol?: boolean
  terminalColorQueryReplies?: {
    foreground?: unknown
    background?: unknown
  }
  // Declare hidden state before output so main owns startup queries.
  initiallyHidden?: boolean
  // Persist pane binding before returning spawn so an abrupt app kill cannot lose daemon history.
  tabId?: string
  leafId?: string
  // Explicit restart must replace a live owner that ordinary spawn would reattach.
  replacesPtyId?: string
  // Validate untyped placement only through parseTerminalPanePlacement.
  placement?: unknown
  // Accept declared restore intent only through isRestoreSpawnIntent.
  spawnIntent?: unknown
  // Only `true` counts: a window restore no user act asked for.
  wslPassiveRestore?: unknown
  // Validate untyped launch input through AgentLaunch.safeParse.
  agentLaunch?: unknown
  // Options `command` applies; read through readLaunchSessionOptions.
  launchSessionOptions?: unknown
  // Main validates renderer telemetry; retain unknown input types at the IPC boundary.
  telemetry?: {
    agent_kind?: unknown
    launch_source?: unknown
    request_kind?: unknown
  }
}

export type AdoptStablePaneArgs = {
  deferredStartupPromise?: Promise<void>
  cols: number
  rows: number
  cwd?: string
  connectionId?: string | null
  worktreeId?: string
  preAllocatedHandle?: string
  tabId: string
  leafId: string
  validateAttach?: (ptyId: string) => void
  onAdopted?: (result: PtySpawnResult) => void
  onOutcome?: (outcome: PtySpawnOutcome, operation: PaneSpawnOperation) => void
  completed?: AdoptStablePaneResult
  ownsPaneSpawnReservation?: true
  reservation?: PaneSpawnReservation
  stoppedPtyId?: string
  renderer?: boolean
  signal?: AbortSignal
  spawnFresh?: (operation: PaneSpawnOperation) => Promise<PtySpawnResult>
  /** See StablePaneSpawnContext; the kept binding rides on the fresh operation, and adoption retires it if no spawn takes it. */
  keepAbsentBinding?: boolean
  attachOnlyView?: true
}

export type AdoptStablePaneResult = {
  operation?: PaneSpawnOperation
  result: PtySpawnResult
  outcome?: PtySpawnOutcome
  owner: StablePaneOwner
  materialized?: true
}

export type PtySpawnIpcDeps = PtySpawnCodexResumeDeps & {
  runtime?: OrcaRuntimeService
  store?: Store
  ptyWindowHolders?: PtyWindowHolderRegistry
  getSettings?: () => GlobalSettings
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  prepareClaudeAuth?: PrepareClaudeAuth
  options?: {
    prepareCodexSessionResume?: PrepareCodexSessionResume
    onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
  }
  getLocalPtyProviderStartupPromise?: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  getLocalPtyStartupPromise: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  adoptStablePane: (args: AdoptStablePaneArgs) => Promise<AdoptStablePaneResult | null>
  assertWorkspaceAcceptsNewPty: (
    worktreeId: string | undefined,
    sessionId?: string,
    cwd?: string,
    passiveWslRestore?: boolean,
    connectionId?: string | null
  ) => Promise<PtyStartAdmission> | void
  resolvePtySpawnStartupCwd: (
    worktreeId: string | undefined,
    cwd: string | undefined,
    missingDirFallback?: TerminalStartupCwdMissingDirFallback,
    connectionId?: string | null
  ) => string | undefined
  transitionSpawnHiddenRendererPtyDeliveryState: (id: string, hidden: boolean) => void
  trustedTerminalHandleEnv: Set<string>
  sendPtySpawnedToRenderer: (id: string) => void
  syncPtyBackgroundedDelivery: (id: string, caller: string) => void
  stopReplacedPty: (
    id: string,
    options?: { resumesAgent?: boolean; validateOwner?: () => void }
  ) => Promise<void>
}
