import * as z from 'zod'
import {
  ParallelBranchKey,
  ParallelBranchPin,
  ParallelStageExtension,
  type ParallelWorkspaceRequest
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { operationSha256 } from './pipeline-operation-registry'

export type ParallelEncode = (value: unknown) => string

type BranchDependencies = Pick<
  ParallelBranchPin,
  'dependencyDigests' | 'stageDigest' | 'sourceCommit'
>

export function pinParallelInputs(
  encode: ParallelEncode,
  extension: ParallelStageExtension,
  inputs: Readonly<Record<string, unknown>>,
  dependencies: (member: {
    key: string
    stageId: string
    workspace: ParallelWorkspaceRequest
    input: ParallelBranchPin['input']
  }) => BranchDependencies
): ParallelBranchPin[] {
  const plan = ParallelStageExtension.parse(extension)
  const keys = new Set<string>()
  const pin = (
    key: string,
    stageId: string,
    workspace: ParallelWorkspaceRequest,
    value: unknown
  ): ParallelBranchPin => {
    if (keys.has(key)) {
      throw new Error('pipeline_parallel_duplicate_key')
    }
    keys.add(key)
    // The canonical encoder checks typed values before the JSON shape is traversed.
    const inputDigest = operationSha256(encode(value))
    const input = ParallelBranchPin.shape.input.parse(value)
    const member = { key, stageId, workspace, input }
    const dependency = dependencies(member)
    if (workspace.kind === 'isolated' && !dependency.sourceCommit) {
      throw new Error('pipeline_parallel_source_required')
    }
    const basis = { key, stageId, workspace, inputDigest, ...dependency }
    return ParallelBranchPin.parse({ ...basis, input, digest: operationSha256(encode(basis)) })
  }
  const branches =
    plan.kind === 'parallel'
      ? plan.branches.map(({ key, stageId, workspace, inputKey }) =>
          pin(key, stageId, workspace, ownInput(inputs, inputKey))
        )
      : z
          .array(ParallelBranchPin.shape.input)
          .parse(ownInput(inputs, plan.itemsInput))
          .map((item) =>
            pin(
              ParallelBranchKey.parse(ownInput(item, plan.itemKey)),
              plan.body.stageId,
              plan.body.workspace,
              item
            )
          )
  return branches.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
}

function ownInput(input: Readonly<Record<string, unknown>>, key: string): unknown {
  if (!Object.hasOwn(input, key)) {
    throw new Error('pipeline_parallel_input_missing')
  }
  return input[key]
}

export function verifyParallelPin(
  encode: ParallelEncode,
  plan: ParallelStageExtension,
  value: ParallelBranchPin
): ParallelBranchPin {
  const pin = ParallelBranchPin.parse(value)
  const { digest, input, ...basis } = pin
  const member =
    plan.kind === 'foreach' ? plan.body : plan.branches.find(({ key }) => key === pin.key)
  if (
    !member ||
    member.stageId !== pin.stageId ||
    member.workspace.kind !== pin.workspace.kind ||
    (plan.kind === 'foreach' &&
      (!Object.hasOwn(input, plan.itemKey) || input[plan.itemKey] !== pin.key)) ||
    (pin.workspace.kind === 'isolated' && !pin.sourceCommit) ||
    operationSha256(encode(input)) !== pin.inputDigest ||
    operationSha256(encode(basis)) !== digest
  ) {
    throw new Error('pipeline_parallel_pin_mismatch')
  }
  return pin
}
