import { OrcaRuntimeWithWindowOwnership } from '../../window-ownership/orca-runtime-window-ownership'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isTerminalPromptQueueAgent } from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { AgentPromptActivity } from '../input/agent-prompt-submission-verification'
import { isShellInFront } from '../input/terminal-command-paint-record'
import { isPtyActivelyTyping } from '../wait/terminal-delivery-hold'
import { TUI_IDLE_QUIESCENCE_MS } from '../wait/terminal-idle-policy'
import { TerminalPromptQueueEngine } from './prompt-queue-engine'
import type {
  PromptQueueBlocker,
  PromptQueueHost,
  PromptQueueReadyWait,
  PromptQueueSendOptions,
  PromptQueueSessionRead,
  PromptQueueTarget
} from './prompt-queue-host'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

/** Long enough for a turn's first working edge; a command that starts none is judged by the queue. */
const TURN_START_OBSERVATION_MS = 5000

/** Runs each pane's prompt queue on the host that owns the pane's terminal. */
export abstract class OrcaRuntimeWithTerminalPromptQueue extends OrcaRuntimeWithWindowOwnership {
  private promptQueueEngine: TerminalPromptQueueEngine | null = null
  private readonly promptQueueAgentEpochs = new Map<string, number>()
  private readonly promptQueueShellSeen = new Set<string>()

  get terminalPromptQueues(): TerminalPromptQueueEngine {
    if (!this.promptQueueEngine) {
      const engine = new TerminalPromptQueueEngine(this.createPromptQueueHost())
      // An agent's own status change (turn end, exit, a dialog) is when a waiting queue re-reads it.
      this.agentTransitions.subscribe((change) => engine.wakePane(change.paneKey))
      this.promptQueueEngine = engine
    }
    return this.promptQueueEngine
  }

  protected override recordTerminalSideEffectFact(
    ptyId: string,
    fact: TerminalSideEffectFact
  ): void {
    if (fact.kind === 'agent-exited') {
      this.advancePromptQueueAgentEpoch(ptyId)
      this.promptQueueEngine?.wakePty(ptyId)
    }
    super.recordTerminalSideEffectFact(ptyId, fact)
  }

  protected override resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    super.resolvePtyExitWaiters(pty, ptyId)
    this.promptQueueEngine?.wakePty(ptyId)
  }

  private advancePromptQueueAgentEpoch(ptyId: string): void {
    this.promptQueueAgentEpochs.set(ptyId, (this.promptQueueAgentEpochs.get(ptyId) ?? 0) + 1)
  }

  private createPromptQueueHost(): PromptQueueHost {
    return {
      resolvePane: (paneKey) => this.resolvePromptQueuePane(paneKey),
      readSession: (target) => this.readPromptQueueSession(target),
      readActivity: (target) => this.getAgentPromptActivity(target.handle, target.ptyId),
      readBlocker: (target) => this.readPromptQueueBlocker(target),
      waitReady: (target, signal, timeoutMs) =>
        this.waitPromptQueueReady(target, signal, timeoutMs),
      readScreen: (ptyId) => ({
        outputSequence: this.getPtyOutputSequence(ptyId),
        lastOutputAt: this.readOutputClockAt(ptyId),
        composerText: this.readCaughtUpComposerTypedText(ptyId) || null
      }),
      readTurnInterrupted: (target, sinceMs) => {
        const rows = this.readHookRowJoinForPty(target.ptyId, target.handle)?.hookRows ?? []
        const finished = rows.filter((row) => row.state === 'done' && row.stateStartedAt >= sinceMs)
        return finished.length === 0 ? null : finished.some((row) => row.interrupted === true)
      },
      send: (target, text, options) => this.sendPromptQueueItem(target, text, options),
      now: () => Date.now()
    }
  }

  private async sendPromptQueueItem(
    target: PromptQueueTarget,
    text: string,
    options: PromptQueueSendOptions
  ): Promise<RuntimeTerminalSend> {
    const sent = await this.sendTerminalAgentPrompt(target.handle, text, {
      // Orca submits it for the person, so it is neither their typing nor a draft.
      inputKind: 'orchestration',
      acceptQueued: true,
      requestId: options.requestId,
      observationTimeoutMs: TURN_START_OBSERVATION_MS,
      expectedBinding: options.expectedBinding,
      withholdSubmitOnDialog: true,
      onPermission: 'refuse',
      beforeWrite: () => options.beforeFirstWrite(),
      onSubmitWritten: options.onSubmitWritten,
      onInputAccepted: options.onInputAccepted
    })
    // A command that started no turn must not keep a claim on the next prompt's turn; the queue
    // judges it from the screen and sees a late turn start itself.
    if (sent.prompt && !sent.prompt.stages.includes('turn_started')) {
      this.forgetTerminalAgentPromptRequest(target.handle, sent.prompt)
    }
    return sent
  }

  private resolvePromptQueuePane(paneKey: string): PromptQueueTarget | null {
    const parsed = parsePaneKey(paneKey)
    const leaf = parsed ? this.leaves.get(this.getLeafKey(parsed.tabId, parsed.leafId)) : undefined
    const pty = leaf?.ptyId ? this.ptysById.get(leaf.ptyId) : undefined
    if (!pty) {
      return null
    }
    try {
      return { handle: this.issuePtyHandle(pty), ptyId: pty.ptyId }
    } catch {
      return null
    }
  }

  private readPromptQueueSession(target: PromptQueueTarget): PromptQueueSessionRead {
    const pty = this.ptysById.get(target.ptyId)
    if (!pty || (!pty.connected && pty.lastExitCode !== null)) {
      return { kind: 'exited' }
    }
    if (!pty.connected) {
      return { kind: 'disconnected' }
    }
    const shellInFront = isShellInFront(pty)
    // The shell's own prompt ends the agent's session even if no exit fact reached us.
    if (shellInFront && !this.promptQueueShellSeen.has(target.ptyId)) {
      this.promptQueueShellSeen.add(target.ptyId)
      this.advancePromptQueueAgentEpoch(target.ptyId)
    }
    const agent = shellInFront
      ? null
      : (pty.foregroundAgent ?? pty.launchAgent ?? pty.launchCommandAgent ?? null)
    const agentEpoch = this.promptQueueAgentEpochs.get(target.ptyId) ?? 0
    if (!agent) {
      return { kind: 'no-agent', shellInFront, agentEpoch }
    }
    this.promptQueueShellSeen.delete(target.ptyId)
    if (!isTerminalPromptQueueAgent(agent)) {
      return isTuiAgent(agent)
        ? { kind: 'unsupported-agent' }
        : { kind: 'no-agent', shellInFront, agentEpoch }
    }
    let binding: ReturnType<typeof this.getTerminalPromptRequestBinding>
    try {
      binding = this.getTerminalPromptRequestBinding(target.handle)
    } catch {
      return { kind: 'disconnected' }
    }
    return {
      kind: 'agent',
      binding: {
        ptyId: binding.ptyId,
        processIncarnation: binding.processIncarnation,
        generation: binding.generation,
        agent,
        agentEpoch
      }
    }
  }

  /** Every hold the mailbox honors, plus an uncapped draft: a queue waits as long as the person types. */
  private readPromptQueueBlocker(target: PromptQueueTarget): PromptQueueBlocker | null {
    const { handle, ptyId } = target
    let activity: AgentPromptActivity
    try {
      activity = this.getAgentPromptActivity(handle, ptyId)
    } catch {
      return { kind: 'not-ready' }
    }
    if (activity.status === 'permission') {
      return { kind: 'approval' }
    }
    const refusal = this.deliveryRefusal(ptyId)
    if (refusal === 'no-terminal') {
      return { kind: 'not-ready' }
    }
    switch (refusal?.kind) {
      case 'prompt':
      case 'blocked':
        return { kind: 'approval' }
      case 'overlay':
      case 'feedback-survey':
      case 'open-subagent':
        return { kind: 'menu' }
      case 'draft':
        return { kind: 'draft' }
      case 'busy-program':
        return { kind: 'agent-unrecognized' }
      case undefined:
      case 'unsettled':
        break
      case 'asleep':
      case 'stopping':
      case 'restoring':
      case 'unverified':
      case 'unreachable':
      case 'not-read':
      case 'behind-prompt':
      case 'detached':
      case 'refused':
      case 'failed-turn':
        return { kind: 'not-ready' }
    }
    const facts = this.terminalRunFacts
    if (
      isPtyActivelyTyping(facts, ptyId) ||
      this.readCaughtUpComposerTypedText(ptyId) ||
      this.providerScreenHasComposerDraft(ptyId)
    ) {
      return { kind: 'draft' }
    }
    // A prompt the person just submitted may not have flipped the title to working yet.
    const typedAt = facts.readLastTypedInputAt(ptyId)
    if (typedAt !== null && Date.now() - typedAt < TUI_IDLE_QUIESCENCE_MS) {
      return { kind: 'not-ready' }
    }
    return activity.status === 'working' ? { kind: 'busy' } : null
  }

  private async waitPromptQueueReady(
    target: PromptQueueTarget,
    signal: AbortSignal,
    timeoutMs: number
  ): Promise<PromptQueueReadyWait> {
    try {
      const result = await this.waitForTerminal(target.handle, {
        condition: 'tui-idle',
        timeoutMs,
        signal,
        // A queue keeps running with no window open.
        outlivesRenderer: true
      })
      return result.blockedReason ? 'blocked' : result.satisfied ? 'ready' : 'timeout'
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (signal.aborted || message === 'request_aborted') {
        return 'aborted'
      }
      return message === 'timeout' ? 'timeout' : 'exited'
    }
  }
}
