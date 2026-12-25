import { OrcaRuntimeWithTerminalAgentStatus } from './terminal-agent-status-and-submission'
import { createAgentPromptRenderGate } from './agent-prompt-render-gate'
import type { AgentPromptRenderGate, AgentPromptRenderGateHost } from './agent-prompt-render-gate'
import type { SleptAgentWakes } from '../../orchestration/mailbox/routing/slept-agent-wakes'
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
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'
import type { TerminalCursorContext } from '../../../../shared/terminal/input/terminal-composer-draft'
import { hasCachedUnexpectedLaunchComposerText } from '../wait/launch-unexpected-composer-text'
import { AgentPromptReceipts } from './agent-prompt-receipts'
import type { AgentPromptBinding } from './agent-prompt-receipts'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { HookSilentSendGuard } from './terminal-hook-silent-send-guard'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { AgentPromptWritability } from './agent-prompt-writability'
import { HeldPromptDrafts } from './held-prompt-drafts'
import { HeldAgentPromptRetries } from './held-agent-prompt-retries'
import { AgentPromptPermissionGuards } from './agent-prompt-permission-guards'
import { AgentPromptSubmitHolds } from './agent-prompt-submit-holds'
import { AgentPromptSubmissions } from './agent-prompt-submissions'
import type { AgentPromptSubmissionsHost } from './agent-prompt-submissions'

export abstract class OrcaRuntimeWithCreateAgentPromptRenderGate extends OrcaRuntimeWithTerminalAgentStatus {
  readonly hookSilentSendGuard = new HookSilentSendGuard({
    getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
    getForegroundProcess: async (ptyId) => (await this.ptyForegroundAgent.read(ptyId))?.process,
    getPaneKey: (handle) => this.getPaneKeyForTerminalHandle(handle),
    getHandlesForPty: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
    getHookRows: (paneKey, handle) => this.publicPaneStatusFn?.(paneKey, handle) ?? [],
    getPaneAgent: (ptyId) => this.getPaneTerminalAgent(ptyId),
    getTitle: (handle, ptyId) => this.getTerminalAgentStatusSnapshot(handle, ptyId).title
  })

  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>
  protected abstract assertForegroundBeforeEnter(ptyId: string): Promise<void>
  protected abstract writeTerminalAgentPrompt(
    ...args: Parameters<AgentPromptSubmissionsHost['write']>
  ): ReturnType<AgentPromptSubmissionsHost['write']>

  protected readonly agentPromptCorrelation = new AgentPromptRequestCorrelation()

  protected readonly agentPromptReceipts = new AgentPromptReceipts({
    correlation: this.agentPromptCorrelation,
    getBinding: (handle) => this.getTerminalPromptRequestBinding(handle),
    getActivity: (handle, ptyId, waitTextCache) =>
      this.getAgentPromptActivity(handle, ptyId, waitTextCache),
    getExplicitStatus: (handle, ptyId) => this.getFreshExplicitAgentStatusForHandle(handle, ptyId),
    getPty: (ptyId) => this.ptysById.get(ptyId)
  })

  protected readonly agentPromptWritability = new AgentPromptWritability({
    getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
    assertHandleTargetsPty: (handle, ptyId) =>
      this.assertLiveTerminalHandleTargetsPty(handle, ptyId),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    isStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
    getBinding: (handle) => this.getTerminalPromptRequestBinding(handle)
  })

  protected readonly heldPromptDrafts = new HeldPromptDrafts(
    {
      getPaneAgent: (ptyId) => this.getPaneTerminalAgent(ptyId),
      getPtyAgent: (ptyId) => this.getPtyAgent(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      readWaitScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId)
    },
    this.terminalScreens,
    this.antigravityMailGuard
  )

  protected readonly heldPromptRetries = new HeldAgentPromptRetries(
    {
      getPtyAgent: (ptyId) => this.getPtyAgent(ptyId),
      getActivity: (handle, ptyId) => this.getAgentPromptActivity(handle, ptyId),
      isStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
      blocksMail: (ptyId) => this.terminalInputHolds.blocksMail(ptyId),
      getLifecycleSignal: (ptyId) => this.getPtyLifecycleSignal(ptyId),
      assertForegroundBeforeEnter: (ptyId) => this.assertForegroundBeforeEnter(ptyId),
      getController: () => this.ptyController
    },
    this.agentPromptWritability,
    this.heldPromptDrafts
  )

  protected readonly agentPromptPermissionGuards = new AgentPromptPermissionGuards(
    {
      getActivity: (handle, ptyId, waitTextCache) =>
        this.getAgentPromptActivity(handle, ptyId, waitTextCache),
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      readWaitScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId),
      getRecipientAgent: (ptyId) => this.getMailRecipientAgent(ptyId),
      hasMailFlight: (ptyId) => this.orchestrationMailboxPointerDelivery.hasFlight(ptyId)
    },
    this.terminalScreens,
    this.terminalRunFacts,
    this.heldPromptDrafts
  )

  protected readonly agentPromptSubmitHolds = new AgentPromptSubmitHolds(
    {
      getActivity: (handle, ptyId) => this.getAgentPromptActivity(handle, ptyId),
      readWaitScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId),
      getPaneAgent: (ptyId) => this.getPaneTerminalAgent(ptyId),
      getPtyAgent: (ptyId) => this.getPtyAgent(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId)
    },
    this.terminalScreens,
    this.terminalRunFacts
  )

  protected readonly agentPromptSubmissions = new AgentPromptSubmissions(
    {
      getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
      assertHandleTargetsPty: (handle, ptyId) =>
        this.assertLiveTerminalHandleTargetsPty(handle, ptyId),
      getActivity: (handle, ptyId) => this.getAgentPromptActivity(handle, ptyId),
      getPaneKey: (handle) => this.getPaneKeyForTerminalHandle(handle),
      subscribeTransitions: (listener) => this.agentTransitions.subscribe(listener),
      subscribeToExit: (ptyId, exited) => this.subscribeToPtyExit(ptyId, exited),
      write: (...args) => this.writeTerminalAgentPrompt(...args)
    },
    this.agentPromptWritability,
    this.restoredAgentDialogs
  )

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

  protected abstract readonly sleptAgentWakes: SleptAgentWakes

  protected createAgentPromptRenderGate(
    ptyId: string,
    pasteIngestMs: number,
    prompt?: string
  ): AgentPromptRenderGate | null {
    return createAgentPromptRenderGate(this.renderGateHost, ptyId, pasteIngestMs, prompt)
  }

  /** The rows around the cursor of a screen model that has caught up on every PTY chunk; null when unknown. */
  protected readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null {
    const state = this.terminalScreens.wholeModel(ptyId)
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
    const state = this.terminalScreens.wholeModel(ptyId)
    return hasCachedUnexpectedLaunchComposerText({
      state,
      appliedSize: state?.emulator.getAppliedSize() ?? null,
      ptyOutputSequence: this.getPtyOutputSequence(ptyId),
      awaitingUserInput: this.terminalInputHolds.isAwaitingUserInput(ptyId),
      agent: this.getPaneAgentForTuiIdle(ptyId),
      readScreenLines: () => readScreen?.() ?? this.terminalScreens.readRuled(ptyId)?.lines ?? null,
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
    const slept = this.sleptAgentWakes.wait(handle, options)
    if (slept) {
      return slept
    }
    // A saved pane main holds with no terminal yet starts first (once, shared).
    const starting = this.restoredHandlePanes.start(handle, { ...options, passive: true })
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
              this.sleptAgentWakes.wait(handle, {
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

  getTerminalPromptRequestBinding(handle: string): AgentPromptBinding {
    const live = this.getLivePtyForHandle(handle)
    const ptyId = live?.pty.ptyId ?? this.getLiveLeafForHandle(handle).leaf.ptyId
    if (!ptyId) {
      throw new Error('terminal_not_writable')
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const incarnationId = live?.pty.incarnationId ?? this.ptysById.get(ptyId)?.incarnationId
    return {
      ptyId,
      processIncarnation: incarnationId ?? `${this.runtimeId}:${ptyId}:${generation}`,
      generation
    }
  }

  registerCarriedLaunchPromptDelivery(
    ...args: Parameters<AgentPromptReceipts['registerCarriedLaunch']>
  ): ReturnType<AgentPromptReceipts['registerCarriedLaunch']> {
    return this.agentPromptReceipts.registerCarriedLaunch(...args)
  }

  forgetTerminalAgentPromptRequest(...args: Parameters<AgentPromptReceipts['forget']>): void {
    this.agentPromptReceipts.forget(...args)
  }

  /** Settles a hook report's turn start as it arrives; a prompt's own observer may have stopped waiting. */
  protected settleHookTurnStart(row: { paneKey: string; terminalHandle?: string }): void {
    const ptyId =
      (row.terminalHandle && this.getLivePtyForHandle(row.terminalHandle)?.pty.ptyId) ||
      this.getPtyRecordForPaneKey(row.paneKey)?.ptyId
    if (!ptyId || !this.agentPromptCorrelation.hasRequests(ptyId)) {
      return
    }
    const handle = row.terminalHandle ?? this.getExistingTerminalHandlesForPtyId(ptyId)[0]
    // The observer's own reader, so both name a turn by the same start.
    const startedAt =
      handle && this.getFreshExplicitAgentStatusForPty(handle, ptyId)?.mainAgentWorkingStartedAt
    if (startedAt) {
      this.agentPromptCorrelation.settleHookTurnStart(
        ptyId,
        this.getPtyLifecycleGeneration(ptyId),
        startedAt
      )
    }
  }

  observeTerminalAgentPrompt(
    ...args: Parameters<AgentPromptReceipts['observe']>
  ): ReturnType<AgentPromptReceipts['observe']> {
    return this.agentPromptReceipts.observe(...args)
  }

  readTerminalAgentPromptAftermath(
    ...args: Parameters<AgentPromptReceipts['readAftermath']>
  ): ReturnType<AgentPromptReceipts['readAftermath']> {
    return this.agentPromptReceipts.readAftermath(...args)
  }
}
