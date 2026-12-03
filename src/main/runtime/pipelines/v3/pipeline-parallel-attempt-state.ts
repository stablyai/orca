import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { ParallelAgentBinding, ParallelAttempt } from './pipeline-parallel-state'

export type ParallelAttemptMutation =
  | { kind: 'bind'; agent: ParallelAgentBinding }
  | { kind: 'observe'; response: NonNullable<ParallelAgentBinding['response']> }
  | { kind: 'accept' | 'retry'; decisionId: string; expectedRevision: number }

export function applyParallelAttemptMutation(
  attempt: ParallelAttempt,
  mutation: ParallelAttemptMutation,
  revision: number,
  owner: string | undefined
): ParallelAttempt {
  if (mutation.kind === 'retry') {
    if (attempt.retry === mutation.decisionId) {
      return attempt
    }
    if (
      revision !== mutation.expectedRevision ||
      (attempt.number ?? 1) >= 3 ||
      attempt.retry ||
      !['failed', 'blocked'].includes(attempt.result.state) ||
      !attempt.result.evidence.length
    ) {
      throw new Error('pipeline_parallel_retry_unproven')
    }
    return { ...attempt, retry: mutation.decisionId }
  }

  if (!owner || owner !== attempt.ownerInvocationId) {
    throw new Error('pipeline_parallel_owner_changed')
  }
  if (mutation.kind === 'accept') {
    if (attempt.acceptedByOwner === mutation.decisionId) {
      return attempt
    }
    if (
      revision !== mutation.expectedRevision ||
      attempt.acceptedByOwner ||
      !attempt.agent?.ownerGate ||
      attempt.result.state !== 'complete'
    ) {
      throw new Error('pipeline_parallel_agent_review_conflict')
    }
    return { ...attempt, acceptedByOwner: mutation.decisionId }
  }
  if (mutation.kind === 'bind') {
    const { agent } = mutation
    if (
      !attempt.workspace ||
      attempt.command ||
      attempt.agent ||
      agent.response ||
      attempt.result.state !== 'unknown' ||
      agent.session.kind !== 'structured'
    ) {
      throw new Error('pipeline_parallel_agent_binding_conflict')
    }
    return { ...attempt, agent }
  }
  if (
    mutation.kind !== 'observe' ||
    !attempt.agent ||
    attempt.result.state !== 'unknown' ||
    (attempt.agent.response &&
      encodePipelineJson(attempt.agent.response) !== encodePipelineJson(mutation.response))
  ) {
    throw new Error('pipeline_parallel_agent_binding_conflict')
  }
  return attempt.agent.response
    ? attempt
    : { ...attempt, agent: { ...attempt.agent, response: mutation.response } }
}
