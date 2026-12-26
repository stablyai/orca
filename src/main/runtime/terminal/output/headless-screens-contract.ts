import type { TerminalCursorContext } from '#shared/terminal/input/terminal-composer-draft'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { WorkerRecovery } from '../../orchestration/workers/worker-recovery-contract'
import type { Late } from '../../parts/late'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyPruning } from '../lifecycle/pty-pruning-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { TerminalViews } from '../view/terminal-views-contract'
import type { HeadlessTerminalLiveOutput } from './headless-terminal-live-output'
import type { HeadlessTerminalModels } from './headless-terminal-models'
import type { HeadlessTerminalReplacement } from './headless-terminal-replacement'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'
import type { PaintedTerminalReads } from './painted-terminal-reads'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { PtyOutputIngestion } from './pty-output-ingestion-contract'
import type { TerminalOutput } from './terminal-output-contract'
import type { TerminalScreens } from './terminal-screens'
import type { TrustDialogStatusObserver } from './trust-dialog-status-observer'
import type { TrustedTerminalScreens } from './trusted-terminal-screens'

/** Main's own model of every terminal screen. */
export type HeadlessScreens = {
  readonly headlessTerminals: ReadonlyMap<string, RuntimeHeadlessTerminal>
  readonly providerBuffers: ProviderTerminalBuffers
  readonly terminalScreens: TerminalScreens
  readonly headlessRetention: HeadlessTerminalRetention
  readonly headlessModels: HeadlessTerminalModels
  readonly headlessReplacement: HeadlessTerminalReplacement
  readonly trustDialogStatus: TrustDialogStatusObserver
  readonly headlessLiveOutput: HeadlessTerminalLiveOutput
  readonly paintedReads: PaintedTerminalReads
  readonly trustedScreens: TrustedTerminalScreens

  prefersProviderSnapshot(ptyId: string): boolean
  forgetSnapshotPreference(ptyId: string): void
  /** Forgets the provider frame facts of a PTY whose screen restarts or ends. */
  forgetProviderVisibleState(ptyId: string): void
  isHydrating(ptyId: string): boolean
  captureAgentRestartHistorySeed(
    ptyId: string
  ): ReturnType<ProviderTerminalBuffers['captureRestartHistorySeed']>
  maybeHydrateHeadlessFromRenderer(ptyId: string): Promise<boolean> | null
  /** The rows around the cursor of a screen model that has caught up on every PTY chunk; null when unknown. */
  readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null
  /** The user's text in a composer the screen model has fully caught up on; null when unknown. */
  readCaughtUpComposerTypedText(ptyId: string): string | null
}

export type HeadlessScreensDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  ptyHost: PtyHost
  output: TerminalOutput

  agents: Late<
    PaneAgents,
    | 'antigravityMailGuard'
    | 'getPaneAgentForTuiIdle'
    | 'ptyForegroundAgent'
    | 'readLaunchedAgentForeground'
    | 'readPtyAgentStatusRow'
    | 'restoredAgentDialogs'
  >
  views: Late<TerminalViews, 'shouldForwardTerminalQueryReply'>
  input: Late<TerminalInput, 'waitBlockedChecks'>
  tabs: Late<SessionTabLists, 'touchMobileSessionSnapshotsForPty'>
  workers: Late<AgentWorkers, 'settleLostAgentSession'>
  recovery: Late<WorkerRecovery, 'legacyWorkerRecovery'>
  ingestion: Late<PtyOutputIngestion, 'seededTitles'>
  pruning: Late<PtyPruning, 'replaceProviderProcess'>
  registry: Late<PtyRegistry, 'ensurePtyRecord'>
}

/** What the runtime service offers its callers from here. */
export const HEADLESS_SCREENS_API = [
  'clearHeadlessTerminalBuffer',
  'clearTerminalBuffer',
  'hasHeadlessTerminalState',
  'headlessTerminalRecovery',
  'holdHeadlessTerminalThroughExit',
  'isTerminalAlternateScreen',
  'maybeHydrateHeadlessFromRenderer',
  'readHeadlessTerminalColorState',
  'readPlaceholderImageCommands',
  'reflowHeadlessTerminalToPtyGrid',
  'rendererTerminalSerializer',
  'resetHeadlessTerminalInputModes',
  'resetTerminalInputModes',
  'resizeHeadlessTerminalToPtyGrid',
  'resolveProviderSnapshotSequence',
  'seedHeadlessTerminal',
  'seedTerminalRestoreTail',
  'serializeAuthoritativeTerminalBuffer',
  'serializeHiddenOutputRecoveryBuffer',
  'serializeMainTerminalBuffer',
  'serializeRendererTerminalBuffer',
  'serializeTerminalBuffer',
  'synchronizePtyOutputSequenceFromProvider'
] as const
