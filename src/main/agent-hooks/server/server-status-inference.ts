import type { RemoteAgentInterruptDispatch } from '../../../shared/agent-hook-listener/transport/agent-hook-interrupt-reconciliation'
import type { ClaudeTerminalEvidence } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import { InterruptInference } from './interrupt-inference'
import { QuestionAnsweredInference } from './question-answered-inference'
import { AgentHookServerRowOwnership } from './server-row-ownership'

export abstract class AgentHookServerStatusInference extends AgentHookServerRowOwnership {
  private readonly questionAnswers = new QuestionAnsweredInference(this.state, {
    restate: (row) => this.applyRestatedStatus(row),
    settlingPermission: (settles, restate) => this.whileSettlingClaudePermission(settles, restate)
  })
  protected readonly interrupts = new InterruptInference(this.state, {
    statusHooksEnabled: () => this.statusHooksEnabled,
    isStopping: (paneKey) => this.terminalPaneLifecycle?.isStopping(paneKey),
    inferQuestionAnswered: (request) => this.inferQuestionAnswered(request),
    claimedRunRestedWithoutResult: (paneKey) =>
      this.programStatusFacets.claimedRunRestedWithoutResult(paneKey, 'claude'),
    restate: (row) => this.applyRestatedStatus(row),
    settlingPermission: (settles, restate) => this.whileSettlingClaudePermission(settles, restate)
  })

  subscribeRemoteInterruptRequests(
    listener: (command: RemoteAgentInterruptDispatch) => void
  ): () => void {
    return this.interrupts.subscribeRemoteInterruptRequests(listener)
  }

  inferQuestionAnswered(request: AgentQuestionAnsweredInferenceRequest): boolean {
    return this.questionAnswers.infer(request)
  }

  inferInterrupt(request: AgentInterruptInferenceRequest): boolean {
    return this.interrupts.infer(request)
  }

  observeClaudeTerminalEvidence(paneKey: string, evidence: ClaudeTerminalEvidence): void {
    if (evidence.kind === 'input') {
      if (evidence.fromUser && evidence.data.length > 0) {
        this.clearSystemSessionQueryEnding()
      }
      this.programStatusFacets.noteInput(paneKey)
    }
    this.interrupts.observeClaudeTerminal(paneKey, evidence)
  }
}
