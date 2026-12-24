import { getOrcaDispatchBriefPointerDispatchId } from '../../../../shared/orchestration/workers/dispatch-brief-pointer'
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

  /** Register a spawn-baseline prompt receipt so carried argv launches reuse observeTerminalAgentPrompt. */
  registerCarriedLaunchPromptDelivery(
    handle: string,
    agent: TerminalAgent | null,
    requestId: string
  ): RuntimeTerminalPromptDelivery | undefined {
    try {
      const binding = this.getTerminalPromptRequestBinding(handle)
      const settlementAgent = isTerminalSendSettlementAgent(agent) ? agent : null
      const receipt: RuntimeTerminalPromptDelivery = {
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
      if (settlementAgent) {
        this.registerAgentPromptRequest(binding.ptyId, receipt)
      }
      return receipt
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
    receipt: RuntimeTerminalPromptDelivery,
    windowsBrief?: string
  ): void {
    const {
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt,
      submit
    } = receipt
    const dispatchId =
      receipt.provider === 'codex' &&
      windowsBrief &&
      getOrcaDispatchBriefPointerDispatchId(windowsBrief)
    this.agentPromptCorrelation.register(ptyId, {
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt: baselineExplicitWorkingStartedAt ?? null,
      ...(dispatchId && submit && 'enteredAt' in submit
        ? { codexBrief: { dispatchId, enteredAt: submit.enteredAt } }
        : {})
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

  protected observeAgentPromptWorkingTitle(ptyId: string, sequence: number): void {
    this.agentPromptCorrelation.observeWorkingTitle(
      ptyId,
      sequence,
      (generation, dispatchId, startedAt) => {
        if (this.getPtyLifecycleGeneration(ptyId) !== generation) {
          return false
        }
        const handle = this.handleByPtyId.get(ptyId)
        const current = handle ? this.getFreshExplicitAgentStatusForPty(handle, ptyId) : null
        return (
          current?.mainAgentWorkingStartedAt === startedAt &&
          current.codexBrief?.dispatchId === dispatchId
        )
      }
    )
  }

  protected clearAgentPromptCorrelationForPty(ptyId: string): void {
    this.agentPromptCorrelation.clearForPty(ptyId)
  }
}
