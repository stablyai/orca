import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  sameInstructionBaseline,
  type AgentSessionInstructionBaseline,
  type AgentSessionInstructionPolicy
} from '../../../../shared/agent-session/agent-session-instruction-policy'
import { recordAgentSessionProviderHandle } from '../ownership/agent-session-provider-handle-transition'
import { agentSessionInstructionScope } from './agent-session-instruction-scope'
import {
  priorInstructionComparison,
  recordOpenedInstructionPolicy,
  type OpenedInstructionPolicy
} from './agent-session-opened-instruction-policy'

/** Record commands that move a chat's bot instruction policy. */
export type AgentSessionInstructionRecordCommand =
  | {
      kind: 'instruction-pending'
      account: string
      policy: AgentSessionInstructionPolicy
      priorOperationId?: string
    }
  | {
      kind: 'instruction-baseline'
      expected: AgentSessionInstructionPolicy
      baseline: AgentSessionInstructionBaseline
    }

type ProviderHandleWithInstruction = {
  kind: 'provider-handle'
  args: Omit<Parameters<typeof recordAgentSessionProviderHandle>[0], 'record'>
  instruction?: OpenedInstructionPolicy
}

/** A provider handle records the instruction policy its open delivered alongside it. */
export function applyAgentSessionInstructionRecordCommand(
  record: AgentSessionRecord,
  command: AgentSessionInstructionRecordCommand | ProviderHandleWithInstruction
): AgentSessionRecord {
  switch (command.kind) {
    case 'provider-handle': {
      const started = recordAgentSessionProviderHandle({ ...command.args, record })
      return command.instruction
        ? recordOpenedInstructionPolicy(record, started, command.args.link, command.instruction)
        : started
    }
    case 'instruction-pending': {
      const { account, policy, priorOperationId } = command
      const comparison = policy.comparisonAnchor
        ? priorInstructionComparison(record, policy)
        : undefined
      if (
        record.lease.runtimeFence !== policy.fence ||
        agentSessionInstructionScope(record, account) !== policy.scope ||
        record.instructionPolicy?.operationId !== priorOperationId ||
        (policy.comparisonAnchor !== undefined &&
          (comparison?.anchor !== policy.comparisonAnchor ||
            !sameInstructionBaseline(comparison.baseline, policy.baseline)))
      ) {
        throw new Error('agent_session_checkpoint_stale')
      }
      return { ...record, instructionPolicy: { ...policy, state: 'pending' } }
    }
    case 'instruction-baseline': {
      const { expected, baseline } = command
      const current = record.instructionPolicy
      return current?.state === 'delivered' &&
        record.lease.runtimeFence === expected.fence &&
        current.operationId === expected.operationId &&
        current.generation === expected.generation &&
        current.scope === expected.scope &&
        current.fence === expected.fence &&
        current.anchor === expected.anchor &&
        !sameInstructionBaseline(current.baseline, baseline)
        ? { ...record, instructionPolicy: { ...current, baseline } }
        : record
    }
  }
}
