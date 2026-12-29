import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalPromptDelivery } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import {
  isTerminalSendSettlementAgent,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import type { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import {
  readAgentPromptAftermath,
  type AgentPromptAftermath,
  type AgentStatusReport
} from './agent-prompt-aftermath'
import { isQoderTurnTitle } from '#shared/agent-status/title/providers/qoder-terminal-title'
import {
  isCurrentCommandStatus,
  isCurrentFirstPartyReport,
  isShellInFront
} from './terminal-command-paint-record'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type AgentPromptBinding = { ptyId: string; processIncarnation: string; generation: number }

export type AgentPromptReceiptsHost = {
  readonly correlation: AgentPromptRequestCorrelation
  /** The process a handle names now; throws when it names none. */
  getBinding(handle: string): AgentPromptBinding
  getActivity(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): AgentPromptActivity
  getExplicitStatus(
    handle: string,
    ptyId: string
  ): ReturnType<typeof selectFreshExplicitAgentStatus>
  getRawTitle(ptyId: string): string | undefined
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
}

/** Follows a prompt a terminal already accepted: whether the agent took it as a turn, and what came after. */
export class AgentPromptReceipts {
  constructor(private readonly host: AgentPromptReceiptsHost) {}

  /** Register a spawn-baseline prompt receipt so carried argv launches reuse `observe`. */
  registerCarriedLaunch(
    handle: string,
    agent: TerminalAgent | null,
    requestId: string
  ): RuntimeTerminalPromptDelivery | undefined {
    try {
      const binding = this.host.getBinding(handle)
      const settlementAgent = isTerminalSendSettlementAgent(
        agent,
        this.hasCurrentStatusReport(handle, binding.ptyId)
      )
        ? agent
        : null
      if (settlementAgent) {
        this.host.correlation.register(binding.ptyId, {
          generation: binding.generation,
          requestId,
          baselineWorkingSequence: 0,
          baselineExplicitWorkingStartedAt: null
        })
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
  forget(handle: string, prompt: RuntimeTerminalPromptDelivery): void {
    try {
      const binding = this.host.getBinding(handle)
      if (binding.processIncarnation === prompt.processIncarnation) {
        this.host.correlation.forget(binding.ptyId, prompt.generation, prompt.requestId)
      }
    } catch {
      // Terminal already closed; PTY cleanup clears its correlation entries.
    }
  }

  async observe(
    handle: string,
    prompt: RuntimeTerminalPromptDelivery,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<RuntimeTerminalPromptDelivery> {
    const binding = this.host.getBinding(handle)
    if (
      binding.processIncarnation !== prompt.processIncarnation ||
      binding.generation !== prompt.generation
    ) {
      return { ...prompt, observation: 'incarnation_replaced' }
    }
    const waitTextCache: AgentPromptWaitTextCache = {}
    const baseline = this.host.getActivity(handle, binding.ptyId, waitTextCache)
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
        readActivity: () => this.host.getActivity(handle, binding.ptyId, waitTextCache),
        acceptTurnStart: (evidence) =>
          this.host.correlation.acceptTurnStart(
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
      this.host.correlation.forget(binding.ptyId, binding.generation, prompt.requestId)
      return { ...prompt, stages: ['input_accepted', 'turn_started'], observation: 'supported' }
    } catch (error) {
      if (error instanceof Error && error.message === 'agent_prompt_stalled') {
        return prompt
      }
      if (error instanceof Error && error.message === 'agent_prompt_blocked') {
        this.host.correlation.forget(binding.ptyId, binding.generation, prompt.requestId)
        return { ...prompt, observation: 'permission' }
      }
      throw error
    }
  }

  /** One read of what followed `prompt` in its terminal; null when the handle no longer resolves. */
  readAftermath(
    handle: string,
    prompt: RuntimeTerminalPromptDelivery
  ): AgentPromptAftermath | null {
    try {
      const binding = this.host.getBinding(handle)
      if (binding.processIncarnation !== prompt.processIncarnation) {
        return { processReplaced: true }
      }
      return readAgentPromptAftermath(
        prompt,
        this.host.getActivity(handle, binding.ptyId),
        this.readLastAgentStatusReport(handle, binding.ptyId)
      )
    } catch {
      return null
    }
  }

  /** A report an earlier program left in a reused pane says nothing about the agent there now. */
  hasCurrentStatusReport(handle: string, ptyId: string): boolean {
    const pty = this.host.getPty(ptyId)
    if (!pty) {
      return false
    }
    const agent = pty.foregroundAgent ?? pty.launchAgent ?? pty.launchCommandAgent
    if (
      (agent === 'qoder' || agent === 'qoder-cn') &&
      pty.lastAgentStatusObservedLive &&
      pty.lastOscTitleEpochMs !== null &&
      isCurrentCommandStatus(pty, pty.lastOscTitleEpochMs) &&
      !isShellInFront(pty) &&
      isQoderTurnTitle(this.host.getRawTitle(ptyId) ?? '')
    ) {
      return true
    }
    return [this.host.getExplicitStatus(handle, ptyId), pty.lastExplicitAgentStatus].some(
      (report) => report && isCurrentFirstPartyReport(pty, report)
    )
  }

  /** The newer of the agent's hook status and the status it printed into its own terminal. */
  private readLastAgentStatusReport(handle: string, ptyId: string): AgentStatusReport | null {
    const hook = this.host.getExplicitStatus(handle, ptyId)
    const printed = this.host.getPty(ptyId)?.lastExplicitAgentStatus
    if (printed && (!hook || printed.updatedAt > hook.updatedAt)) {
      return {
        status: mapExplicitAgentStateToRuntimeTerminalStatus(printed.state),
        at: printed.updatedAt
      }
    }
    return hook ? { status: hook.status, at: hook.updatedAt } : null
  }
}
