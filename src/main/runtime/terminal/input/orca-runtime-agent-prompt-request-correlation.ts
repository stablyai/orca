import { OrcaRuntimeWithHookSilentSendGuard } from './terminal-hook-silent-send-guard'
import { submittedAgentPromptText } from './agent-prompt-submit-delivery'
import { promptQueueKey } from './terminal-agent-status-and-submission'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalPromptDelivery } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type {
  AgentPromptActivity,
  AgentPromptTurnStartEvidence,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import {
  readAgentPromptWaitText,
  isTerminalSendSettlementAgent,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import {
  readAgentPromptAftermath,
  type AgentPromptAftermath,
  type AgentStatusReport
} from './agent-prompt-aftermath'
import {
  getDisplayPromptLifecycle,
  mapExplicitAgentStateToRuntimeTerminalStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'

export abstract class OrcaRuntimeWithAgentPromptRequestCorrelation extends OrcaRuntimeWithHookSilentSendGuard {
  protected observePromptHookStart(row: EnrichedAgentHookEventPayload): void {
    if (
      row.structuredHost ||
      row.isReplay ||
      row.payload.state !== 'working' ||
      (!this.agentPromptCorrelation.needsHookStart() &&
        this.agentPromptSubmissionTailByPtyId.size === 0)
    ) {
      return
    }
    const pty = this.getPtyRecordForPaneKey(row.paneKey)
    if (!pty?.connected) {
      return
    }
    const { ptyId } = pty
    const generation = this.ptyLifecycleGenerationById.get(ptyId)
    if (
      generation === undefined ||
      (!this.agentPromptCorrelation.needsHookStart(ptyId) &&
        !this.agentPromptSubmissionTailByPtyId.has(promptQueueKey(ptyId, generation)))
    ) {
      return
    }
    const handle =
      this.handleByPtyId.get(ptyId) ?? this.getExistingTerminalHandlesForPtyId(ptyId)[0]
    if (handle) {
      const explicit = this.getFreshExplicitAgentStatusForPty(handle, ptyId)
      const digest =
        row.turnStartedAt &&
        row.turnStartedAt === explicit?.turnStartedAt &&
        !row.toolAgentId &&
        row.hasExplicitPrompt
          ? row.submittedPromptDigest
          : undefined
      this.readPromptHookStart(ptyId, generation, explicit, digest)
    }
  }

  protected getAgentPromptActivity(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): AgentPromptActivity {
    this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
    const outputSequence = this.getPtyOutputSequence(ptyId)
    const explicit = this.getFreshExplicitAgentStatusForPty(handle, ptyId)
    const explicitFloor = this.agentPromptExplicitStatusFloorByPtyId.get(ptyId)
    const nativeLifecycle = this.agentPromptLifecycleByPtyId.get(ptyId)
    // Compare against main's projected baseline, which held a stale-working clear.
    const lifecycle = getDisplayPromptLifecycle(
      nativeLifecycle,
      this.getPtyTitleDisplayClear(ptyId)
    )
    const ptyStatus =
      lifecycle || explicitFloor === undefined
        ? (this.ptysById.get(ptyId)?.lastAgentStatus ?? null)
        : null
    const lifecycleIsNewer =
      lifecycle &&
      (!explicit ||
        lifecycle.updatedAt > explicit.updatedAt ||
        (lifecycle.updatedAt === explicit.updatedAt && lifecycle.status === 'permission'))
    const waitText = waitTextCache
      ? readAgentPromptWaitText(
          waitTextCache,
          outputSequence,
          () => this.getTerminalAgentStatusSnapshot(handle, ptyId).waitText
        )
      : undefined
    const waitInputs = this.getTerminalWaitPermissionInputs(handle, ptyId, waitText)
    const status = this.hasAuthoritativeTerminalWaitPermission(
      waitInputs.terminal,
      explicit,
      waitInputs.lifecycle
    )
      ? 'permission'
      : lifecycleIsNewer
        ? lifecycle.status
        : (explicit?.status ?? ptyStatus ?? null)
    const generation = this.getPtyLifecycleGeneration(ptyId)
    return {
      generation,
      permissionSequence: this.agentPromptPermissionSequenceByPtyId.get(ptyId) ?? 0,
      workingSequence: nativeLifecycle?.workingSequence ?? 0,
      // A prompt starts the main agent's turn; child work can hold the row working across it.
      explicitWorkingStartedAt: this.readPromptHookStart(ptyId, generation, explicit),
      historicalHookStart:
        explicit?.status !== 'working' || explicit.mainAgentWorkingStartedAt === null,
      outputSequence,
      status
    }
  }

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
      if (settlementAgent) {
        this.trackPromptRequest(binding.ptyId, binding.generation, requestId)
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

  protected trackPromptRequest(
    ptyId: string,
    generation: number,
    requestId: string | undefined,
    baseline?: AgentPromptActivity,
    payload?: string
  ): () => void {
    if (!requestId) {
      return () => {}
    }
    this.agentPromptCorrelation.register(
      ptyId,
      {
        generation,
        requestId,
        baselineWorkingSequence: baseline?.workingSequence ?? 0,
        baselineExplicitWorkingStartedAt: baseline?.explicitWorkingStartedAt ?? null
      },
      payload ? submittedAgentPromptText(payload) : undefined
    )
    return () => this.forgetAgentPromptRequest(ptyId, generation, requestId)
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
