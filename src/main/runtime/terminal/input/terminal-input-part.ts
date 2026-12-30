import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '#shared/terminal/runtime-policy/terminal-limit-policy'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { LazyRuntimeTerminalWait } from '../../construction/lazy-runtime-terminal-io'
import { RuntimeMessageWaiters } from '../../orchestration/mailbox/runtime-message-waiters'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { TerminalTurnStopPresses } from '../stop/terminal-turn-stop-presses'
import type { TerminalTurnStops } from '../stop/terminal-turn-stops'
import { readScreenClearingBlockedTail } from '../wait/blocked-tail-screen-clear'
import { hasCachedUnexpectedLaunchComposerText } from '../wait/launch-unexpected-composer-text'
import type { TerminalInputHolds } from '../wait/terminal-input-holds'
import type { TerminalInteractiveWaits } from '../wait/terminal-interactive-wait'
import { createTerminalQuestionWaits } from '../wait/terminal-question-waits'
import { createTerminalWaitPermissionInputs } from '../wait/terminal-wait-permission-inputs'
import { TerminalWaits } from '../wait/terminal-waits'
import type { WaitBlockedChecks } from '../wait/wait-blocked-checks'
import { type AgentPromptControls, createAgentPromptControls } from './agent-prompt-controls'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import { readAgentSubmitInput } from './agent-submit-input'
import type { AgentPromptBinding, AgentPromptReceipts } from './agent-prompt-receipts'
import type { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { AgentPromptSends } from './agent-prompt-sends'
import type { AgentPromptExpectedBinding } from './agent-prompt-write-options'
import type { HeldAgentPromptRetries } from './held-agent-prompt-retries'
import type { HeldPromptDrafts } from './held-prompt-drafts'
import { resolvePtyWriteHostPlatform } from './pty-write-host-platform'
import type { TerminalInput, TerminalInputDeps } from './terminal-input-contract'
import { createTerminalInputGuards } from './terminal-input-guards'
import { readTerminalPersonHold, type TerminalPersonHold } from './terminal-person-hold'
import { PluginHookedTerminalInput } from './terminal-plugin-hooked-input'
import { readHandlePtyId } from './terminal-send-target'
import { TerminalTextSends } from './terminal-text-sends'
import { isLocalPromptEditorOpen } from './local-prompt-editor'
import type { UnsentComposerText } from './unsent-composer-text'
import type { WindowsAntigravityPromptFileTracker } from './windows-antigravity-prompt-file-tracker'

export class TerminalInputPart implements TerminalInput {
  readonly messageWaiters = new RuntimeMessageWaiters()
  readonly waitBlockedChecks: WaitBlockedChecks
  readonly agentPromptLifecycles: AgentPromptLifecycles
  readonly unsentComposerText: UnsentComposerText
  readonly terminalInputHolds: TerminalInputHolds
  readonly windowsAntigravityPromptFiles: WindowsAntigravityPromptFileTracker
  readonly agentPromptCorrelation: AgentPromptRequestCorrelation
  readonly heldPromptDrafts: HeldPromptDrafts
  readonly heldPromptRetries: HeldAgentPromptRetries
  readonly terminalWait: LazyRuntimeTerminalWait
  readonly terminalTurnStops: TerminalTurnStops

  private readonly prompts: AgentPromptControls
  private readonly waits: TerminalWaits
  private readonly questionWaits: TerminalInteractiveWaits
  private readonly turnStopPresses: TerminalTurnStopPresses
  private readonly pluginHookedInput: PluginHookedTerminalInput
  private readonly textSends: TerminalTextSends

  constructor(private readonly deps: TerminalInputDeps) {
    const guards = createTerminalInputGuards(deps)
    this.waitBlockedChecks = guards.waitBlockedChecks
    this.agentPromptLifecycles = guards.agentPromptLifecycles
    this.unsentComposerText = guards.unsentComposerText
    this.terminalInputHolds = guards.terminalInputHolds

    const readInputs = createTerminalWaitPermissionInputs(deps, guards.agentPromptLifecycles)
    this.questionWaits = createTerminalQuestionWaits(deps, readInputs)
    this.waits = new TerminalWaits(deps)
    this.terminalWait = this.waits.terminalWait
    this.turnStopPresses = new TerminalTurnStopPresses(deps, guards.agentPromptLifecycles)
    this.terminalTurnStops = this.turnStopPresses.stops

    this.prompts = createAgentPromptControls(
      deps,
      guards.agentPromptLifecycles,
      guards.terminalInputHolds,
      readInputs
    )
    this.windowsAntigravityPromptFiles = this.prompts.promptFiles
    this.agentPromptCorrelation = this.prompts.correlation
    this.heldPromptDrafts = this.prompts.heldDrafts
    this.heldPromptRetries = this.prompts.heldRetries

    this.textSends = new TerminalTextSends(deps)
    this.pluginHookedInput = createPluginHookedInput(
      deps,
      this.textSends,
      new AgentPromptSends(deps, this.prompts)
    )
  }

  sendTerminal(
    ...args: Parameters<PluginHookedTerminalInput['send']>
  ): Promise<RuntimeTerminalSend> {
    return this.pluginHookedInput.send(...args)
  }

  readTerminalSubmitInput(ptyId: string): Promise<string> {
    return readAgentSubmitInput(this.deps, ptyId)
  }

  sendTerminalAgentPrompt(
    ...args: Parameters<PluginHookedTerminalInput['sendAgentPrompt']>
  ): Promise<RuntimeTerminalSend> {
    return this.pluginHookedInput.sendAgentPrompt(...args)
  }

  evaluateLaunchDraftPluginHook(
    ...args: Parameters<PluginHookedTerminalInput['evaluateLaunchDraft']>
  ): ReturnType<PluginHookedTerminalInput['evaluateLaunchDraft']> {
    return this.pluginHookedInput.evaluateLaunchDraft(...args)
  }

  writeTerminalPreviewInput(ptyId: string, data: string): Promise<boolean> {
    return this.textSends.writePreview(ptyId, data)
  }

  /** Input from the CLI or another client can start a command that prints nothing: the pane reads as after its own input. */
  noteRuntimeTerminalInput(ptyId: string): void {
    this.deps.output.terminalSideEffects.record(ptyId, { kind: 'foreground-changed', input: true })
  }

  handlePtyId(handle: string): string | undefined {
    return readHandlePtyId(this.deps.records, handle)
  }

  getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform {
    return resolvePtyWriteHostPlatform(this.deps.records.ptysById.get(ptyId))
  }

  /** Null when the local terminal owner has no fork gate (in-process fallback, older daemon). */
  async terminalLimit(update?: TerminalLimitUpdate): Promise<TerminalLimitStatus | null> {
    return (await this.deps.ptyHost.ptyController?.terminalLimit?.(update)) ?? null
  }

  getTerminalPromptRequestBinding(handle: string): AgentPromptBinding {
    return this.prompts.readBinding(handle)
  }

  /** Throws once the handle runs another process than `expected`. */
  assertTerminalPromptBinding(handle: string, expected: AgentPromptExpectedBinding): void {
    this.prompts.writability.assertExpectedBinding(handle, expected)
  }

  readTerminalPersonHold(handle: string): Promise<TerminalPersonHold | null> {
    return readTerminalPersonHold(
      this.deps,
      this.agentPromptLifecycles,
      this.prompts.permissionGuards,
      this.terminalInputHolds,
      handle
    )
  }

  registerCarriedLaunchPromptDelivery(
    ...args: Parameters<AgentPromptReceipts['registerCarriedLaunch']>
  ): ReturnType<AgentPromptReceipts['registerCarriedLaunch']> {
    return this.prompts.receipts.registerCarriedLaunch(...args)
  }

  forgetTerminalAgentPromptRequest(...args: Parameters<AgentPromptReceipts['forget']>): void {
    this.prompts.receipts.forget(...args)
  }

  observeTerminalAgentPrompt(
    ...args: Parameters<AgentPromptReceipts['observe']>
  ): ReturnType<AgentPromptReceipts['observe']> {
    return this.prompts.receipts.observe(...args)
  }

  readTerminalAgentPromptAftermath(
    ...args: Parameters<AgentPromptReceipts['readAftermath']>
  ): ReturnType<AgentPromptReceipts['readAftermath']> {
    return this.prompts.receipts.readAftermath(...args)
  }

  settleHookTurnStart({
    paneKey,
    terminalHandle
  }: Parameters<TerminalInput['settleHookTurnStart']>[0]): void {
    const { records } = this.deps
    const named = terminalHandle
      ? records.getLivePtyForHandle(terminalHandle)?.pty.ptyId
      : undefined
    const ptyId = named ?? records.getPtyRecordForPaneKey(paneKey)?.ptyId
    if (!ptyId || !this.agentPromptCorrelation.hasRequests(ptyId)) {
      return
    }
    // An agent that outlived a restart still reports its old handle, which names no terminal now.
    const handle = named ? terminalHandle : records.getExistingTerminalHandlesForPtyId(ptyId)[0]
    if (handle) {
      // The observer's own reader, so both name a turn and its edges alike.
      this.agentPromptCorrelation.settleHookReport(ptyId, this.prompts.readActivity(handle, ptyId))
    }
  }

  readOpenCodeStartupPromptOwner(ptyId: string, incarnationId: string, launchToken: string) {
    const pty = this.deps.records.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== incarnationId) {
      return null
    }
    // The launch route records who it launched only just after the spawn returns.
    if (pty.launchToken === null && pty.launchAgent === null && pty.launchIncarnationId === null) {
      return 'pending' as const
    }
    if (
      pty.launchIncarnationId !== incarnationId ||
      pty.launchToken !== launchToken ||
      (pty.launchAgent !== 'opencode' && pty.launchAgent !== 'opencode2')
    ) {
      return null
    }
    return this.deps.records.terminalRunFacts.read(ptyId, incarnationId)
  }

  composerHoldsUnsentText(ptyId: string): boolean {
    return this.unsentComposerText.isHeld(ptyId)
  }

  /** Text in the editor an agent opened for its prompt counts too. */
  async readUnsentText(ptyId: string): Promise<boolean | null> {
    const unsent = await this.unsentComposerText.read(ptyId)
    const { ptyController } = this.deps.ptyHost
    return unsent || (await isLocalPromptEditorOpen(ptyController, ptyId)) || unsent
  }

  hasUnexpectedLaunchComposerText(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean {
    const { output, screens, agents } = this.deps
    const state = screens.terminalScreens.wholeModel(ptyId)
    return hasCachedUnexpectedLaunchComposerText({
      state,
      appliedSize: state?.emulator.getAppliedSize() ?? null,
      ptyOutputSequence: output.getPtyOutputSequence(ptyId),
      awaitingUserInput: this.terminalInputHolds.isAwaitingUserInput(ptyId),
      agent: agents.getPaneAgentForTuiIdle(ptyId),
      readScreenLines: () =>
        readScreen?.() ?? screens.terminalScreens.readRuled(ptyId)?.lines ?? null,
      readTypedText: () => screens.readCaughtUpComposerTypedText(ptyId)
    })
  }

  readCurrentTerminalWaitScreen(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null | undefined> {
    return this.deps.screens.terminalScreens.readForWait(ptyId)
  }

  readScreenClearingBlockedTailForPty(ptyId: string, tailText: string): string | null {
    return readScreenClearingBlockedTail({
      agent: () => this.deps.agents.getPaneAgentForTuiIdle(ptyId),
      readScreen: () => this.deps.screens.terminalScreens.readCaughtUpRuled(ptyId),
      tailText,
      clearStamp: () => this.waitBlockedChecks.clearStamp(ptyId)
    })
  }

  releaseScreenIdle(ptyId: string, inFront: TerminalAgent | null): void {
    this.deps.agents.screenIdle.release(ptyId, inFront)
  }

  getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined> {
    return this.questionWaits.read(handle)
  }

  waitForTerminal(...args: Parameters<TerminalWaits['wait']>): Promise<RuntimeTerminalWait> {
    return this.waits.wait(...args)
  }

  buildTuiIdleProbeResult(
    handle: string,
    blockedReason: RuntimeTerminalWaitBlockedReason | null
  ): RuntimeTerminalWait {
    return this.waits.probeResult(handle, blockedReason)
  }

  resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.waits.settleOnExit(pty, ptyId)
  }

  resolvePtyTuiIdleWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.waits.settleOnIdleTitle(pty, ptyId)
  }

  tryArmTerminalTurnStop(
    ...args: Parameters<TerminalTurnStopPresses['tryArm']>
  ): ReturnType<TerminalTurnStopPresses['tryArm']> {
    return this.turnStopPresses.tryArm(...args)
  }

  pressTerminalTurnStop(...args: Parameters<TerminalTurnStopPresses['press']>): Promise<void> {
    return this.turnStopPresses.press(...args)
  }

  retireTerminalTurnStop(ptyId: string): void {
    this.terminalInputHolds.endWorkerStop(ptyId)
    this.terminalTurnStops.retire(ptyId)
  }
}

function createPluginHookedInput(
  { records }: TerminalInputDeps,
  textSends: TerminalTextSends,
  promptSends: AgentPromptSends
): PluginHookedTerminalInput {
  return new PluginHookedTerminalInput(
    {
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getLivePty: (handle) => records.getLivePtyForHandle(handle)?.pty,
      getPtyId: (handle) => readHandlePtyId(records, handle),
      issueHandle: (pty) => records.issuePtyHandle(pty),
      send: (...args) => textSends.send(...args),
      sendAgentPrompt: (...args) => promptSends.send(...args)
    },
    records.terminalResumeScopes
  )
}
