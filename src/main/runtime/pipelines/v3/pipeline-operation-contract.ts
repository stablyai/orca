import type { z } from 'zod'
import type { PipelineOperationReconcileParams } from '../../../../shared/rpc-contract/pipeline-v3-operation-params'
import type {
  OperationExecutor,
  OperationManifest
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type {
  OperationAcceptance,
  OperationDisposition,
  OperationEffect,
  OperationEffectFact,
  OperationExecutionState,
  OperationObservation,
  OperationInvocation,
  OperationPhase,
  OperationRequest,
  OperationTargetPin
} from '../../../../shared/pipelines/v3/pipeline-operation-receipts'

import type {
  ResourceAttempt,
  ResourceClaim,
  ResourceClaimPort
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import type { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'

export type OperationClaim = ResourceClaim

export type OperationIdentity = {
  invocation: OperationInvocation
  request: OperationRequest
  requestText: string
  payloadDigest: string
}

export type OperationClaimPort = ResourceClaimPort & {
  lookup(attempt: ResourceAttempt, target: OperationTargetPin): Promise<OperationClaim | undefined>
}

export type OperationExecution = {
  receiptId: string
  claim: OperationClaim | null
  startedAt: number
  finishedAt: number
  state: OperationExecutionState
  reason?: string
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  outputTruncated: boolean
  terminationProof: string | null
  stdoutBytes: number
  stdoutDigest: string | null
  result?: Record<string, unknown>
} & (
  | { runner: 'operation.argv@1'; executor: OperationExecutor }
  | { runner: 'operation.workspaceCommand@1'; executor: WorkflowCommandDefinition }
)

export type OperationReceipt = {
  identity: OperationIdentity
  revision: number
  phase: OperationPhase
  disposition: OperationDisposition
  reason: string | null
  claim: OperationClaim | null
  execution: OperationExecution | null
  effect: OperationEffect
  acceptance: OperationAcceptance | null
}

type Persisted<T> = T | Promise<T>

export type OperationJournalPort = {
  reserve(identity: OperationIdentity): Persisted<{ receipt: OperationReceipt; created: boolean }>
  read(effectId: string): Persisted<OperationReceipt | undefined>
  update(
    previous: OperationReceipt,
    patch: Partial<Omit<OperationReceipt, 'identity' | 'revision'>>
  ): Persisted<OperationReceipt>
  facts(
    runId: string,
    afterRevision: number,
    limit: number
  ): Persisted<{ revision: number; fact: OperationEffectFact }[]>
}

export type WorkflowOperationReconcileRequest = z.infer<typeof PipelineOperationReconcileParams>

export type WorkflowOperationJournalPort = OperationJournalPort & {
  reconcileReply(
    scope: WorkflowOperationReconcileRequest
  ): Persisted<OperationReceipt | null | undefined>
  recordReconcileReply(scope: WorkflowOperationReconcileRequest): Persisted<OperationReceipt | null>
}

export const PIPELINE_OPERATION_STORE_OPS = [
  'reserve',
  'read',
  'update',
  'facts',
  'reconcileReply',
  'recordReconcileReply'
] as const satisfies readonly (keyof WorkflowOperationJournalPort)[]

export type OperationAdapter = {
  supports(target: OperationTargetPin): boolean
  targetIdempotency: boolean
  // The owning adapter verifies the exact claim and target expectation inside its effect boundary.
  apply(
    identity: OperationIdentity,
    claim: OperationClaim,
    result: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<OperationObservation>
  // A missing entry is inconclusive while any delivery can still apply the exact request.
  observe(
    identity: OperationIdentity,
    claim: OperationClaim
  ): Promise<OperationObservation | undefined>
}

export type RegisteredOperation = {
  manifest: OperationManifest
  adapter: OperationAdapter
  program: {
    installedInterpreter(): Promise<string>
    installedArtifact(): Promise<Uint8Array>
  }
}

export function isOperationObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
