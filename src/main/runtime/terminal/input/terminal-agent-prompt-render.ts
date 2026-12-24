import { OrcaRuntimeWithSubmitTerminalAgentPrompt } from './terminal-agent-prompt-submit'
import {
  createAgentPromptRenderGate,
  type AgentPromptRenderGate,
  type AgentPromptRenderGateHost
} from './agent-prompt-render-gate'
import { SetupTerminalCompletion } from '../wait/setup-terminal-completion'
import type { TerminalWaiter } from '../wait/terminal-waiter'
import { TuiIdleVisibleReadProbe } from '../wait/tui-idle-visible-read-probe'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from '../wait/terminal-wait-results'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason,
  RuntimeTerminalWaitCondition
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import { hasCachedUnexpectedLaunchComposerText } from '../wait/launch-unexpected-composer-text'

export abstract class OrcaRuntimeWithCreateAgentPromptRenderGate extends OrcaRuntimeWithSubmitTerminalAgentPrompt {
  private readonly renderGateHost: AgentPromptRenderGateHost = {
    getPty: (ptyId) => this.ptysById.get(ptyId),
    catchUpScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId),
    readComposerTypedText: (ptyId) => this.readCaughtUpComposerTypedText(ptyId),
    getTerminalSize: (ptyId) => this.getTerminalSize(ptyId),
    subscribeToTerminalData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener)
  }

  private readonly tuiIdleVisibleReadProbe = new TuiIdleVisibleReadProbe({
    readTerminal: (handle, opts, providerSnapshot) =>
      this.readTerminal(handle, opts, providerSnapshot),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    waiters: this.terminalWaiters,
    evidence: this.tuiIdleEvidenceSource
  })

  private readonly setupTerminals = new SetupTerminalCompletion({
    getPtyIdForHandle: (handle) => this.getTerminalPtyIdForHandle(handle),
    completionTokens: this.setupCompletionTokenByPtyId,
    readRecentOutput: (ptyId) => this.recentPtyOutputById.get(ptyId)?.read(),
    subscribeToTerminalData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
    waitForTerminal: (handle, options) => this.waitForTerminal(handle, options)
  })

  /** A wait on an Agent-slept pane, answered as for an idle agent; null when the handle isn't slept. */
  protected abstract waitForSleptAgent(
    handle: string,
    options?: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
    }
  ): Promise<RuntimeTerminalWait> | null

  protected createAgentPromptRenderGate(
    ptyId: string,
    pasteIngestMs: number,
    prompt?: string
  ): AgentPromptRenderGate | null {
    return createAgentPromptRenderGate(this.renderGateHost, ptyId, pasteIngestMs, prompt)
  }

  /** The rows around the cursor of a screen model that has caught up on every PTY chunk; null when unknown. */
  protected readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null {
    const state = this.readWholeScreenModel(ptyId)
    return state && state.outputSequence === this.getPtyOutputSequence(ptyId)
      ? state.emulator.getCursorLineContext(rows)
      : null
  }

  /** The user's text in a composer the screen model has fully caught up on; null when unknown. */
  protected readCaughtUpComposerTypedText(ptyId: string): string | null {
    return readTerminalComposerTypedText(this.readCaughtUpCursor(ptyId))
  }

  protected hasUnexpectedLaunchComposerText(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean {
    const state = this.readWholeScreenModel(ptyId)
    return hasCachedUnexpectedLaunchComposerText({
      state,
      appliedSize: state?.emulator.getAppliedSize() ?? null,
      ptyOutputSequence: this.getPtyOutputSequence(ptyId),
      awaitingUserInput: this.isPtyAwaitingUserInput(ptyId),
      agent: this.getPaneAgentForTuiIdle(ptyId),
      readScreenLines: () => readScreen?.() ?? this.readRuledScreen(ptyId)?.lines ?? null,
      readTypedText: () => this.readCaughtUpComposerTypedText(ptyId)
    })
  }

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
  ): Promise<RuntimeTerminalWait> {
    // A slept agent waits as an idle one rather than waking for a read.
    const slept = this.waitForSleptAgent(handle, options)
    if (slept) {
      return slept
    }
    // A saved pane main holds with no terminal yet starts first (once, shared).
    const starting = this.restoredHandlePanes.start(handle, options ?? {})
    if (starting) {
      const startedAt = Date.now()
      return starting.then(async (target) => {
        // The start spent part of the caller's deadline.
        const timeoutMs = options?.timeoutMs
        const left = timeoutMs && timeoutMs > 0 ? timeoutMs - (Date.now() - startedAt) : timeoutMs
        if (timeoutMs && timeoutMs > 0 && left !== undefined && left <= 0) {
          throw new Error('timeout')
        }
        return {
          ...(await this.terminalWait.wait(target, { ...options, timeoutMs: left })),
          handle
        }
      })
    }
    const condition = options?.condition ?? 'exit'
    const timeoutMs = options?.timeoutMs
    const deadline = timeoutMs && timeoutMs > 0 ? Date.now() + timeoutMs : null
    const settled = this.terminalWait.wait(handle, options)
    // Why: Agent Sleep's stop ends the process, not the agent; the handle waits on as a slept agent.
    return condition !== 'exit'
      ? settled
      : settled.then(
          (result) =>
            (result.status === 'exited' &&
              this.waitForSleptAgent(handle, {
                condition,
                signal: options?.signal,
                ...(deadline === null ? {} : { timeoutMs: Math.max(1, deadline - Date.now()) })
              })) ||
            result
        )
  }

  protected startTuiIdleVisibleReadProbe(
    waiter: TerminalWaiter,
    waiterTimeoutMs: number,
    agent: TuiAgent | null
  ): void {
    this.tuiIdleVisibleReadProbe.start(waiter, waiterTimeoutMs, agent)
  }

  protected buildTuiIdleProbeResult(
    handle: string,
    blockedReason: RuntimeTerminalWaitBlockedReason | null
  ): RuntimeTerminalWait {
    const { pty } = this.getTerminalPtyForHandle(handle)
    return blockedReason
      ? buildPtyTerminalWaitBlockedResult(handle, 'tui-idle', pty, blockedReason)
      : buildPtyTerminalWaitResult(handle, 'tui-idle', pty)
  }

  isSetupTerminalRunning(handle: string): boolean {
    return this.setupTerminals.isRunning(handle)
  }

  waitForSetupTerminalCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }> {
    return this.setupTerminals.waitForCompletion(handle, signal)
  }
}
