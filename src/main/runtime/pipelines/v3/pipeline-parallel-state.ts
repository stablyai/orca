import type {
  ParallelBranchPin,
  ParallelBranchResult,
  ParallelBranchSelector,
  ParallelBranchView,
  ParallelScope,
  ParallelStageExtension,
  ParallelUnknownDisposition,
  ParallelView,
  ParallelWorkspaceBinding
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { operationSha256 } from './pipeline-operation-registry'
import type { ParallelEncode } from './pipeline-parallel-inputs'
import type {
  PipelineV2Candidate,
  PipelineSessionBinding
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import type { ResourceClaim } from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'

export type ParallelVisitOwner = {
  invocationId: string
  inputRevision: number
  sourceRevision: string
}
export type ParallelRunFence = ParallelVisitOwner & { expectedRunRevision: number }
export type ParallelCommandBinding = { claim: ResourceClaim; sourceRevision: string }

export type ParallelAgentBinding = {
  sourceRevision: string
  dispatchId: string
  session: PipelineSessionBinding
  ownerGate?: true
  response?: {
    observation: PipelineV2ResponseObservation
    candidate?: PipelineV2Candidate
  }
}

export type ParallelAttempt = {
  selector: ParallelBranchSelector
  ownerInvocationId?: string
  pin: ParallelBranchPin
  result: ParallelBranchResult
  disposition: ParallelUnknownDisposition | null
  workspace: ParallelWorkspaceBinding | null
  command?: ParallelCommandBinding
  agent?: ParallelAgentBinding
  retry?: string
  acceptedByOwner?: string
  number?: number
}

export type ParallelBranch = {
  key: string
  stageId: string
  desired: ParallelBranchPin | null
  attempt: ParallelAttempt | null
}

export type ParallelState = {
  scope: ParallelScope
  plan: ParallelStageExtension
  revision: number
  owner?: ParallelVisitOwner
  branches: ParallelBranch[]
}

export function parallelBranchView(branch: ParallelBranch): ParallelBranchView {
  const { desired, attempt } = branch
  const current =
    attempt &&
    (attempt.result.state === 'unknown' || attempt.pin.digest === desired?.digest || !desired)
      ? attempt
      : null
  const result = current?.retry ? undefined : current?.result
  return {
    key: branch.key,
    selected: desired !== null,
    stageId: branch.stageId,
    desiredPinDigest: desired?.digest ?? null,
    state: result?.state ?? 'missing',
    reason: result?.state === 'blocked' ? result.reason : null,
    attempt: current?.selector ?? null,
    ...(current?.pin.dependencyDigests.model && { kind: 'agent' as const }),
    ...(current?.number && { attemptNumber: current.number }),
    ...(current?.agent && {
      agent: {
        dispatchId: current.agent.dispatchId,
        sessionId: current.agent.session.sessionId,
        ...(result?.state === 'complete' &&
          current.agent.ownerGate &&
          !current.acceptedByOwner && { awaitingApproval: true }),
        ...(current.agent.response && {
          observation: current.agent.response.observation
        })
      }
    }),
    ...(current?.ownerInvocationId ? { ownerInvocationId: current.ownerInvocationId } : {}),
    workspace: current?.workspace ?? null,
    evidence: result?.evidence ?? [],
    usage: result?.usage ?? null,
    disposition: current?.disposition ?? null
  }
}

export function parallelView(state: ParallelState): ParallelView {
  const branches = state.branches.map(parallelBranchView)
  const selected = branches.filter((branch) => branch.selected)
  const unresolved = branches.some(
    (branch) =>
      branch.state === 'unknown' ||
      (branch.selected && (branch.state === 'blocked' || branch.agent?.awaitingApproval))
  )
  let join: ParallelView['join']
  if (unresolved) {
    join = 'held'
  } else if (selected.some((branch) => branch.state === 'missing')) {
    join = 'pending'
  } else if (selected.length === 0) {
    join = state.plan.join.empty === 'accept' ? 'accepted' : 'held'
  } else if (selected.every((branch) => branch.state === 'complete')) {
    join = 'accepted'
  } else {
    join = state.plan.join.onFailure === 'fail' ? 'failed' : 'held'
  }
  return {
    scope: state.scope,
    ...(state.owner ? { ownerInvocationId: state.owner.invocationId } : {}),
    revision: state.revision,
    join,
    branches
  }
}

export function parallelAcceptedOutputs(state: ParallelState) {
  if (parallelView(state).join !== 'accepted') {
    throw new Error('pipeline_parallel_join_unaccepted')
  }
  return state.branches
    .filter(({ desired }) => desired !== null)
    .map(({ key, attempt }) => {
      if (attempt?.result.state !== 'complete') {
        throw new Error('pipeline_parallel_join_unaccepted')
      }
      return { key, output: attempt.result.output }
    })
}

export function syncParallelBranches(
  state: ParallelState,
  desired: ReadonlyMap<string, ParallelBranchPin>
) {
  const branches = new Map(state.branches.map((branch) => [branch.key, branch]))
  for (const pin of desired.values()) {
    const previous = branches.get(pin.key)
    branches.set(pin.key, {
      key: pin.key,
      stageId: pin.stageId,
      desired: pin,
      attempt: previous?.attempt ?? null
    })
  }
  for (const branch of state.branches) {
    if (!desired.has(branch.key)) {
      branches.set(branch.key, { ...branch, desired: null })
    }
  }
  const next = [...branches.values()].sort((left, right) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0
  )
  const previous = new Map(
    state.branches.map((branch) => [branch.key, branch.desired?.digest ?? null])
  )
  const changed = next.filter(
    (branch) => previous.get(branch.key) !== (branch.desired?.digest ?? null)
  )
  return { next, changed }
}

export function reserveParallelBranches(state: ParallelState, encode: ParallelEncode) {
  const { scope } = state
  const held = state.branches.filter(({ attempt }) => attempt?.result.state === 'unknown').length
  let available = state.plan.concurrency - held
  let currentWorkspaceBusy = Boolean(
    state.owner &&
    state.branches.some(
      ({ attempt }) =>
        attempt?.pin.workspace.kind === 'current' && attempt.result.state === 'unknown'
    )
  )
  const attempts: ParallelAttempt[] = []
  const changed: ParallelBranch[] = []
  const branches = state.branches.map((branch) => {
    const { key, desired, attempt } = branch
    if (
      available <= 0 ||
      !desired ||
      (currentWorkspaceBusy && desired.workspace.kind === 'current') ||
      (attempt &&
        !attempt.retry &&
        (attempt.pin.digest === desired.digest || attempt.result.state === 'unknown'))
    ) {
      return branch
    }
    available--
    currentWorkspaceBusy ||= Boolean(state.owner && desired.workspace.kind === 'current')
    const identity = operationSha256(
      encode([
        scope.runId,
        scope.visitId,
        state.owner?.invocationId ?? null,
        key,
        state.revision,
        desired.digest
      ])
    )
    const reserved: ParallelAttempt = {
      ...(state.owner ? { ownerInvocationId: state.owner.invocationId } : {}),
      selector: {
        scope,
        key,
        pinDigest: desired.digest,
        invocationId: `branch:${identity}`,
        attemptId: `attempt:${identity}`
      },
      ...(attempt?.retry && { number: (attempt.number ?? 1) + 1 }),
      pin: desired,
      result: { state: 'unknown', evidence: [], usage: null },
      disposition: null,
      workspace: null
    }
    const next = { ...branch, attempt: reserved }
    attempts.push(reserved)
    changed.push(next)
    return next
  })
  return { attempts, branches, changed }
}
