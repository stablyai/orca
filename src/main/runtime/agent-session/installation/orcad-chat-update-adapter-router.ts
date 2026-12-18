import { TerminalUpdateAdmissionClosedError } from '../../terminal/stop/terminal-update-admission'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { withOrcadChatUpdateAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { StructuredAgentSessionAdapterRouter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import type { StructuredAgentSessionAdapter as Adapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'

/** A kept provider can start another turn without spawning a process. Fence both paths. */
export class OrcadChatUpdateAdapterRouter extends StructuredAgentSessionAdapterRouter {
  constructor(agents: StructuredAgentRegistry, closeAdapters: () => Promise<void>) {
    super(agents, closeAdapters)
    this.open = guard(this.open)
    this.dispatch = guard(this.dispatch)
    this.compact = guard(this.compact, (error) => ({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', {
          detail: providerDiagnosticOf(error),
          neverReachedAgent: true
        }),
        { surface: 'rejection' }
      )
    }))
    this.changeThreadGoal = guard(this.changeThreadGoal, (error) => ({
      ok: false,
      rejected: error.message
    }))
    this.answerPrompt = guard(this.answerPrompt)
  }

  override acquire(input: Parameters<Adapter['acquire']>[0]) {
    return withOrcadChatUpdateAdmission(() => super.acquire(input))
  }
}

function guard<Input, Result>(
  run: (input: Input) => Promise<Result>,
  refused?: (error: TerminalUpdateAdmissionClosedError) => NoInfer<Result>
) {
  return async (input: Input): Promise<Result> => {
    try {
      return await withOrcadChatUpdateAdmission(() => run(input))
    } catch (error) {
      if (refused && error instanceof TerminalUpdateAdmissionClosedError) {
        return refused(error)
      }
      throw error
    }
  }
}
