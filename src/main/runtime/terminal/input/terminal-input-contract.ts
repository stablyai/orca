import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason,
  RuntimeTerminalWaitCondition
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { LazyRuntimeTerminalWait } from '../../construction/lazy-runtime-terminal-io'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeMessageWaiters } from '../../orchestration/mailbox/runtime-message-waiters'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { StartupPrompts } from '../../workspaces/startup/startup-prompts-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { TerminalOutput } from '../output/terminal-output-contract'
import type { TerminalQueries } from '../query/terminal-queries-contract'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type {
  TerminalTurnStopLease,
  TerminalTurnStopTarget,
  TerminalTurnStops
} from '../stop/terminal-turn-stops'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { TerminalViews } from '../view/terminal-views-contract'
import type { TerminalInputHolds } from '../wait/terminal-input-holds'
import type { WaitBlockedChecks } from '../wait/wait-blocked-checks'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import type { AgentPromptReceipts } from './agent-prompt-receipts'
import type { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import type { HeldAgentPromptRetries } from './held-agent-prompt-retries'
import type { HeldPromptDrafts } from './held-prompt-drafts'
import type { PluginHookedTerminalInput } from './terminal-plugin-hooked-input'
import type { UnsentComposerText } from './unsent-composer-text'
import type { WindowsAntigravityPromptFileTracker } from './windows-antigravity-prompt-file-tracker'

/** Waits, prompt writes, input holds and turn stops. */
export type TerminalInput = {
  readonly terminalWait: LazyRuntimeTerminalWait
  readonly messageWaiters: RuntimeMessageWaiters
  readonly windowsAntigravityPromptFiles: WindowsAntigravityPromptFileTracker
  readonly waitBlockedChecks: WaitBlockedChecks
  readonly agentPromptLifecycles: AgentPromptLifecycles
  readonly unsentComposerText: UnsentComposerText
  readonly terminalInputHolds: TerminalInputHolds
  readonly agentPromptCorrelation: AgentPromptRequestCorrelation
  readonly heldPromptDrafts: HeldPromptDrafts
  readonly heldPromptRetries: HeldAgentPromptRetries
  readonly terminalTurnStops: TerminalTurnStops

  releaseScreenIdle(ptyId: string, inFront: TerminalAgent | null): void
  readCurrentTerminalWaitScreen(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null | undefined>
  /** The caught-up screen when it proves the tail's blocked text was erased in place (#24187, #55072). */
  readScreenClearingBlockedTailForPty(ptyId: string, tailText: string): string | null
  /** Unsent text shown right now; false while the screen is behind its output. */
  composerHoldsUnsentText(ptyId: string): boolean
  readUnsentText(ptyId: string): Promise<boolean | null>
  /** The PTY a handle names right now, read without resolving or refusing the handle. */
  handlePtyId(handle: string): string | undefined
  sendTerminal: PluginHookedTerminalInput['send']
  /** The bytes that submit the prompt of the agent in this terminal. */
  readTerminalSubmitInput(ptyId: string): Promise<string>
  getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined>
  getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform
  hasUnexpectedLaunchComposerText(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean
  waitForTerminal(
    handle: string,
    options?: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
      launchReadiness?: boolean
      acceptsMidTurnInput?: boolean
      outlivesRenderer?: true
    }
  ): Promise<RuntimeTerminalWait>
  buildTuiIdleProbeResult(
    handle: string,
    blockedReason: RuntimeTerminalWaitBlockedReason | null
  ): RuntimeTerminalWait
  readTerminalAgentPromptAftermath: AgentPromptReceipts['readAftermath']
  /** Settles a hook report's turn start as it arrives; a prompt's own observer may have stopped waiting. */
  settleHookTurnStart(row: { paneKey: string; terminalHandle?: string }): void
  resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void
  resolvePtyTuiIdleWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void
  /** The PTY exited or was pruned: its hold ends and its mail is retried through the current owner. */
  retireTerminalTurnStop(ptyId: string): void
  tryArmTerminalTurnStop(route: { addressed: string; mailbox: string }): {
    route: {
      addressed: string
      mailbox: string
    }
    target: TerminalTurnStopTarget
    lease: TerminalTurnStopLease
  } | null
  pressTerminalTurnStop({
    route,
    target,
    lease
  }: {
    route: {
      addressed: string
      mailbox: string
    }
    target: TerminalTurnStopTarget
    lease: TerminalTurnStopLease
  }): Promise<void>
}

export type TerminalInputDeps = {
  mainSurfaces: MainSurfaces
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  views: TerminalViews

  mail: Late<
    AgentMail,
    | 'antigravityMailDismissals'
    | 'deliveryRecheck'
    | 'isHookOnlyAntigravity'
    | 'mailForeground'
    | 'mailPointerRepointScheduler'
    | 'mailboxTerminals'
    | 'orchestrationMailboxOwner'
    | 'orchestrationMailboxPointerDelivery'
    | 'redeliverAfterTurnStop'
    | 'refusesTurnStop'
    | 'resolveOrchestrationPointerSubmitTarget'
  >
  queries: Late<TerminalQueries, 'readTerminal' | 'restoredHandlePanes'>
  startupPrompts: Late<StartupPrompts, 'launchComposerReady'>
  resume: Late<AgentResume, 'sleptAgentWakes' | 'sleptAgents'>
  workers: Late<AgentWorkers, 'hasOpenApproval' | 'workerStopInput'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_INPUT_API = [
  'assertTerminalPromptBinding',
  'evaluateLaunchDraftPluginHook',
  'forgetTerminalAgentPromptRequest',
  'getTerminalInteractiveWait',
  'getTerminalPromptRequestBinding',
  'noteRuntimeTerminalInput',
  'observeTerminalAgentPrompt',
  'readOpenCodeStartupPromptOwner',
  'readTerminalPersonHold',
  'readTerminalSubmitInput',
  'registerCarriedLaunchPromptDelivery',
  'sendTerminal',
  'sendTerminalAgentPrompt',
  'terminalLimit',
  'waitForTerminal',
  'writeTerminalPreviewInput'
] as const
