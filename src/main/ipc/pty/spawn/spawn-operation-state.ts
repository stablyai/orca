import type { AdoptStablePaneArgs } from './spawn-types'
import type { PtySpawnOutcome } from './spawn-outcome'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import type { RuntimePtySpawnState, RuntimePtySpawnArgs } from '../runtime/spawn-state'
import type { PtySpawnTiming } from '../../../pty/spawn/pty-spawn-timing'
import type { PaneSpawnOperation } from '../pane/pane-spawn-operation'
import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import type { AgentSessionResumeClaim } from '../../../runtime/session-lifecycle/projection/agent-session-resume-claims'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'

export type PtySpawnOperationState = Pick<
  RuntimePtySpawnState,
  | 'spawnOptions'
  | 'applyTeamRules'
  | 'cwd'
  | 'provider'
  | 'result'
  | 'codexHomeLaunchStartedAt'
  | 'codexHomeLaunchStartedSequence'
  | 'savedCodexAccountId'
  | 'reattachedCodexHomeRoutes'
  | 'preAdoptedStablePane'
  | 'stablePaneOwner'
  | 'stablePaneBindingPersisted'
  | 'pendingRegistrationPtyId'
  | 'pendingRegistrationClaim'
  | 'rejectedRegistrationCandidate'
  | 'provedSnapshotSeq'
  | 'earlyOutput'
  | 'preparedProvisionalExecutionContext'
  | 'paneSpawnReservationKey'
  | 'paneSpawnReservation'
  | 'finishTerminalInstall'
  | 'releaseWorktreeSpawn'
  | 'effectiveSessionAppId'
  | 'isDaemonHostSpawn'
  | 'expectedWslDistro'
  | 'codexSelectionTarget'
  | 'isClaudeLaunch'
  | 'provisionalPtySize'
  | 'ownsNewIncarnation'
  | 'resumeAdmission'
  | 'startAdmission'
> & {
  deps: Pick<
    PtyRuntimeControllerDeps,
    | 'runtime'
    | 'store'
    | 'getSettings'
    | 'adoptStablePane'
    | 'trustedTerminalHandleEnv'
    | 'getLocalPtyStartupPromise'
    | 'resolvePtySpawnStartupCwd'
    | 'options'
  >
  args: Omit<
    RuntimePtySpawnArgs,
    'spawnIntent' | 'terminalColorQueryReplies' | 'placement' | 'launchToken' | 'resumeOrigin'
  > & {
    attachOnlyView?: unknown
    launchToken?: unknown
    resumeOrigin?: unknown
    replacesPtyId?: string
  }
  replacedPaneOwner?: ReplacedPaneOwner | null
  paneSpawnOperation?: PaneSpawnOperation
  spawnTiming?: PtySpawnTiming
  validateCodexResumeDispatch?: () => void
  /** Holds the session a moved Claude conversation continues in until this start settles. */
  movedResumeClaim?: AgentSessionResumeClaim
  /** Durable checkout instanceId confirmed under the spawn lease for pre-spawn verification. */
  confirmedCheckoutInstanceId?: string
  /** Dispatch passed its last check: from here a failed start may have run something. */
  providerReached?: true
  /** The provider may have started a process even when this start then fails. */
  providerSpawnRequested?: true
  /** Shared cold deferred daemon startup promise so beginPtySpawn doesn't serialize before prepare. */
  deferredStartupPromise?: Promise<void>
}

export type PtySpawnExecutionFacts = {
  sessionId: string | undefined
  paneKey: string | null
  preAllocatedHandle?: string | null
  replacedPaneOwner?: ReplacedPaneOwner | null
  attachOnlyView?: true
  savedResumePaneKey?: string | null
  launchConfig?: SleepingAgentLaunchConfig
  /** Options on the launch command, recorded for the process once it commits. */
  launchSessionOptions?: Readonly<Record<string, SessionOptionValue>>
  suppressRefusedLaunch?: () => void
  validateDispatch?: () => void
  beforeProviderSpawn?: () => void
  reportPtySpawnCommitted?: () => void
}

export type SpawnAdapter<State extends PtySpawnOperationState> = {
  state: State
  prepare: () => Promise<void>
  commit: () => Promise<PtySpawnOutcome>
  facts: () => PtySpawnExecutionFacts
  admission?: Promise<void>
  drainsExitedStart?: true
  onCommitted?: () => void
  onOutcome?: (outcome: PtySpawnOutcome) => void
  onError?: (error: unknown) => unknown
  releasePreparation?: () => void
  releaseHiddenMark?: () => void
  adoption?: () => Pick<
    AdoptStablePaneArgs,
    'renderer' | 'keepAbsentBinding' | 'completed' | 'validateAttach'
  >
  replace?: () => Promise<void>
}
