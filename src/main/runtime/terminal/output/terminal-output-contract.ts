import type { ClaudeTerminalEvidence } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { ProcessedAgentStatusChunk } from '#shared/agent-status/transport/agent-status-osc'
import type { TerminalTitleFactMeta } from '#shared/terminal/output/terminal-output-side-effects'
import type { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { Late } from '../../parts/late'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { RuntimePtyTitleTrackerEntry } from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { CodeBlockRuns } from './code-block-runs'
import type { CommandCodeCompletion } from './command-code-completion'
import type { HeadlessScreens } from './headless-screens-contract'
import type { PtyEscapeTails } from './pty-escape-tails'
import type { PtyOutputSequences } from './pty-output-sequences'
import type { RecentPtyOutputs } from './recent-pty-outputs'
import type {
  RuntimeTerminalDataMeta,
  RuntimeTerminalStreamConsumers
} from './runtime-terminal-stream-consumers'
import type { TerminalAgentStatusPublisher } from './terminal-derived-agent-facts'
import type { TerminalSideEffects } from './terminal-side-effects'

/** Output positions, stream scanners and what is published from output. */
export type TerminalOutput = {
  readonly terminalStreamConsumers: RuntimeTerminalStreamConsumers
  readonly recentPtyOutputs: RecentPtyOutputs
  readonly outputSequences: PtyOutputSequences
  readonly titleTrackers: ReadonlyMap<string, RuntimePtyTitleTrackerEntry>
  readonly escapeTails: PtyEscapeTails
  readonly terminalSideEffects: TerminalSideEffects
  readonly agentStatusPublisher: TerminalAgentStatusPublisher
  readonly commandCodeCompletion: CommandCodeCompletion
  /** Chat code blocks run in this terminal, tracked from its output. */
  readonly codeBlockRuns: CodeBlockRuns

  modeTrackerOf(ptyId: string): TerminalKittyKeyboardModeTracker | undefined
  adoptModeTracker(ptyId: string, tracker: TerminalKittyKeyboardModeTracker): void
  forgetModeTracker(ptyId: string): void
  /** Drops the title tail, the escape tail and the status parser, so a gap or reused id starts clean. */
  forgetScanState(ptyId: string): void
  setTitleTracker(ptyId: string, entry: RuntimePtyTitleTrackerEntry): void
  forgetTitleTracker(ptyId: string): void
  oscTitleTailOf(ptyId: string): string | undefined
  setOscTitleTail(ptyId: string, tail: string | null): void
  /** Scan on arrival for the settled tracker and the shared in-flight capture tracker. */
  scanProviderModeTrackers(ptyId: string, data: string): void
  processAgentStatusOscForPty(ptyId: string, data: string): ProcessedAgentStatusChunk
  emitTerminalAgentStatusEvents: TerminalAgentStatusPublisher['publish']
  isLiveCursorNativeTitle(rawTitle: string, meta?: TerminalTitleFactMeta): boolean
  /** Decorative comparison key: only recognized agent titles fold spinner frames. */
  makeDecorativeTitleGateKey(rawTitle: string, normalizedTitle: string): string
  observeClaudeTerminalEvidence(ptyId: string, evidence: ClaudeTerminalEvidence): void
  classifyPtyTitleStatus(ptyId: string, rawTitle: string): AgentStatus | null
  getPtyOutputSequence(ptyId: string): number
  /** How much output a snapshot from the provider covers that has not arrived here; 0 before the numberings match. */
  getProviderSnapshotLead(ptyId: string, snapshotSequence: number): number
  /** Ends resume onto output published so far: the phone's next subscribe gets a snapshot. */
  resetPublishedCoverage(ptyId: string): void
  /** Whether the quit ledger proves the reattached frame is this agent's own last paint. */
  isRetainedFrameProven(ptyId: string, agent: string): Promise<boolean>
  subscribeToTerminalData(
    ptyId: string,
    listener: (data: string, meta?: RuntimeTerminalDataMeta) => void
  ): () => void
  readRecentTerminalOutput(ptyId: string): string | undefined
  /** The PTY's last lines, read while its record exists: an exit prunes it before any async read. */
  readPtyLastOutput(ptyId: string | null | undefined): string | undefined
  onTitleAgentStatusChanged(): void
}

export type TerminalOutputDeps = {
  host: RuntimeHost
  records: TerminalRecords
  events: RuntimeEvents
  ptyHost: PtyHost

  screens: Late<HeadlessScreens, 'providerBuffers'>
  agents: Late<PaneAgents, 'getAgentStatusTerminalHandleForPaneKey' | 'getPaneTerminalAgent'>
  input: Late<TerminalInput, 'agentPromptLifecycles'>
  mail: Late<AgentMail, 'orchestrationMailboxPointerDelivery'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_OUTPUT_API = [
  'codeBlockRuns',
  'consumeLastPtyEscapeBoundary',
  'getProviderSnapshotLead',
  'getPtyOutputSequence',
  'getTerminalSideEffectSnapshot',
  'getTrackedPtyTitle',
  'isMode2031Subscribed',
  'observeClaudeTerminalEvidence',
  'readExitedLaunchOutput',
  'readRecentTerminalOutput',
  'retainPublishedTerminalOutput',
  'saveReattachedPaintLedger',
  'setDesktopTerminalConsumerAvailable',
  'subscribeToTerminalData'
] as const
