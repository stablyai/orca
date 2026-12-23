import { OrcaRuntimeWithHookSilentSendGuard } from './terminal-hook-silent-send-guard'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalPromptDelivery } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type {
  AgentPromptTurnStartEvidence,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import {
  isTerminalSendSettlementAgent,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import {
  readAgentPromptAftermath,
  type AgentPromptAftermath,
  type AgentStatusReport
} from './agent-prompt-aftermath'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { readCursorComposerDraft } from '../../../../shared/terminal/input/cursor-composer-draft'

export type CursorWorkerComposerSnapshot = {
  draft: string
  ptyId: string
  generation: number
  processIncarnation: string
  typedInputRevision: number
}

export abstract class OrcaRuntimeWithAgentPromptRequestCorrelation extends OrcaRuntimeWithHookSilentSendGuard {
  private readonly agentPromptCorrelation = new AgentPromptRequestCorrelation()

  getTerminalPromptRequestBinding(handle: string): {
    ptyId: string
    processIncarnation: string
    generation: number
  } {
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

  async readCursorWorkerComposer(handle: string): Promise<CursorWorkerComposerSnapshot | null> {
    const binding = this.getTerminalPromptRequestBinding(handle)
    if (
      this.providerSnapshotPreferredPtys.has(binding.ptyId) ||
      !(await this.readCurrentTerminalWaitScreen(binding.ptyId))
    ) {
      return null
    }
    const current = this.getTerminalPromptRequestBinding(handle)
    const state = this.readWholeScreenModel(binding.ptyId)
    const agent = this.getPaneAgentForTuiIdle(binding.ptyId)
    if (
      current.ptyId !== binding.ptyId ||
      current.generation !== binding.generation ||
      current.processIncarnation !== binding.processIncarnation ||
      (agent !== null && agent !== 'cursor') ||
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.emulator.isSynchronizedOutput
    ) {
      return null
    }
    const draft = readCursorComposerDraft(this.readCaughtUpCursor(binding.ptyId, 1))
    return draft === null
      ? null
      : {
          ...binding,
          draft,
          typedInputRevision: this.terminalRunFacts.readTypedInputRevision(binding.ptyId)
        }
  }

  /** Register a spawn-baseline prompt receipt so carried argv launches reuse observeTerminalAgentPrompt. */
  registerCarriedLaunchPromptDelivery(
    handle: string,
    agent: TerminalAgent | null,
    requestId: string
  ): RuntimeTerminalPromptDelivery | undefined {
    try {
      const binding = this.getTerminalPromptRequestBinding(handle)
      const settlementAgent = isTerminalSendSettlementAgent(agent) ? agent : null
      if (settlementAgent) {
        this.registerAgentPromptRequest(binding.ptyId, binding.generation, requestId, 0, null)
      }
      return {
        requestId,
        stages: ['input_accepted'],
        provider: settlementAgent ?? 'unsupported',
        observation: settlementAgent ? 'supported' : 'unsupported',
        processIncarnation: binding.processIncarnation,
        generation: binding.generation,
        baselineWorkingSequence: 0,
        baselineExplicitWorkingStartedAt: null,
        baselinePermissionSequence: 0
      }
    } catch {
      return undefined
    }
  }

  /** Release an unclaimed prompt-correlation registration (e.g. when a brief fetch settled the turn first). */
  forgetTerminalAgentPromptRequest(handle: string, prompt: RuntimeTerminalPromptDelivery): void {
    try {
      const binding = this.getTerminalPromptRequestBinding(handle)
      if (binding.processIncarnation === prompt.processIncarnation) {
        this.forgetAgentPromptRequest(binding.ptyId, prompt.generation, prompt.requestId)
      }
    } catch {
      // Terminal already closed; PTY cleanup clears its correlation entries.
    }
  }

  async observeTerminalAgentPrompt(
    handle: string,
    prompt: RuntimeTerminalPromptDelivery,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<RuntimeTerminalPromptDelivery> {
    const binding = this.getTerminalPromptRequestBinding(handle)
    if (
      binding.processIncarnation !== prompt.processIncarnation ||
      binding.generation !== prompt.generation
    ) {
      return { ...prompt, observation: 'incarnation_replaced' }
    }
    const waitTextCache: AgentPromptWaitTextCache = {}
    const baseline = this.getAgentPromptActivity(handle, binding.ptyId, waitTextCache)
    try {
      await verifyAgentPromptSubmission({
        baseline: {
          ...baseline,
          workingSequence: prompt.baselineWorkingSequence,
          ...(prompt.baselinePermissionSequence !== undefined
            ? { permissionSequence: prompt.baselinePermissionSequence }
            : {}),
          ...(prompt.baselineExplicitWorkingStartedAt !== undefined
            ? { explicitWorkingStartedAt: prompt.baselineExplicitWorkingStartedAt }
            : {})
        },
        readActivity: () => this.getAgentPromptActivity(handle, binding.ptyId, waitTextCache),
        acceptTurnStart: (evidence) =>
          this.acceptAgentPromptTurnStart(
            binding.ptyId,
            binding.generation,
            prompt.requestId,
            prompt.baselineWorkingSequence,
            prompt.baselineExplicitWorkingStartedAt ?? null,
            evidence
          ),
        // Old hosts omit the hook baseline, so their receipts retain title-only observation.
        allowHookEvidence: prompt.baselineExplicitWorkingStartedAt !== undefined,
        allowOutputEvidence: false,
        signal,
        timeoutMs
      })
      this.forgetAgentPromptRequest(binding.ptyId, binding.generation, prompt.requestId)
      return { ...prompt, stages: ['input_accepted', 'turn_started'], observation: 'supported' }
    } catch (error) {
      if (error instanceof Error && error.message === 'agent_prompt_stalled') {
        return prompt
      }
      if (error instanceof Error && error.message === 'agent_prompt_blocked') {
        this.forgetAgentPromptRequest(binding.ptyId, binding.generation, prompt.requestId)
        return { ...prompt, observation: 'permission' }
      }
      throw error
    }
  }

  /** One read of what followed `prompt` in its terminal; null when the handle no longer resolves. */
  readTerminalAgentPromptAftermath(
    handle: string,
    prompt: RuntimeTerminalPromptDelivery
  ): AgentPromptAftermath | null {
    try {
      const binding = this.getTerminalPromptRequestBinding(handle)
      if (binding.processIncarnation !== prompt.processIncarnation) {
        return { processReplaced: true }
      }
      return readAgentPromptAftermath(
        prompt,
        this.getAgentPromptActivity(handle, binding.ptyId),
        this.readLastAgentStatusReport(handle, binding.ptyId)
      )
    } catch {
      return null
    }
  }

  /** The newer of the agent's hook status and the status it printed into its own terminal. */
  private readLastAgentStatusReport(handle: string, ptyId: string): AgentStatusReport | null {
    const hook = this.getFreshExplicitAgentStatusForHandle(handle, ptyId)
    const printed = this.ptysById.get(ptyId)?.lastExplicitAgentStatus
    if (printed && (!hook || printed.updatedAt > hook.updatedAt)) {
      return {
        status: mapExplicitAgentStateToRuntimeTerminalStatus(printed.state),
        at: printed.updatedAt
      }
    }
    return hook ? { status: hook.status, at: hook.updatedAt } : null
  }

  protected registerAgentPromptRequest(
    ptyId: string,
    generation: number,
    requestId: string,
    baselineWorkingSequence: number,
    baselineExplicitWorkingStartedAt: number | null
  ): void {
    this.agentPromptCorrelation.register(ptyId, {
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt
    })
  }

  protected forgetAgentPromptRequest(ptyId: string, generation: number, requestId: string): void {
    this.agentPromptCorrelation.forget(ptyId, generation, requestId)
  }

  protected acceptAgentPromptTurnStart(
    ptyId: string,
    generation: number,
    requestId: string,
    baselineWorkingSequence: number,
    baselineExplicitWorkingStartedAt: number | null,
    evidence: AgentPromptTurnStartEvidence
  ): boolean {
    return this.agentPromptCorrelation.acceptTurnStart(
      ptyId,
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt,
      evidence
    )
  }

  protected clearAgentPromptCorrelationForPty(ptyId: string): void {
    this.agentPromptCorrelation.clearForPty(ptyId)
  }
}
