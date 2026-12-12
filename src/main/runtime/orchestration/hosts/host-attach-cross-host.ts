import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { parseHostSelector } from '../../../../shared/orchestration/hosts/host-selector'
import type { WorkWeight } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { WorkNeeds } from '../../../../shared/orchestration/hosts/host-resources-contract'
import { DEFAULT_WORKER_TRANSFER_MAX_BYTES } from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import { dispatchEndpoint, hostEndpoint } from '../transfer/worker-transfer-endpoints'
import { relayTransfer } from '../transfer/worker-transfer-relay'
import { checkStartTarget } from './host-start-target'
import { paramsFor, placeOnNamedHost, type PlacedStart } from './host-named-placement'
import { placeBySelector } from './host-start-placement'

type Values = Record<string, unknown>

export type CopyRole = 'tester' | 'reviewer'

export type CrossHostInputs = {
  parentId: string
  role: CopyRole
  parentEnvironmentId: string
  weight: WorkWeight
  needs: WorkNeeds
  key: string | undefined
  waitMs: number
  projectKeys: string[]
  agent: string | null
}

/** The host `--on` names, when it is one host other than the parent's; null otherwise. */
export async function namedOtherHost(
  runtime: OrcaRuntimeService,
  on: unknown,
  parentEnvironmentId: string,
  agent: string | null
): Promise<{ environmentId: string; name: string } | null> {
  if (typeof on !== 'string' || on === '') {
    return null
  }
  let selector: ReturnType<typeof parseHostSelector>
  try {
    selector = parseHostSelector(on)
  } catch {
    return null
  }
  if (selector.kind !== 'host') {
    return null
  }
  if (selector.name === COORDINATOR_HOST_ID) {
    return parentEnvironmentId === COORDINATOR_HOST_ID
      ? null
      : { environmentId: COORDINATOR_HOST_ID, name: COORDINATOR_HOST_ID }
  }
  const server = await checkStartTarget(runtime, selector.name, { agent, refuseUntrusted: true })
  return server.environmentId === parentEnvironmentId
    ? null
    : { environmentId: server.environmentId, name: server.name }
}

/** Room for the copy's agent on a named host. */
export async function holdNamedHost(
  runtime: OrcaRuntimeService,
  host: { environmentId: string; name: string },
  inputs: CrossHostInputs
) {
  return placeOnNamedHost(runtime, {
    environmentId: host.environmentId,
    name: host.name,
    weight: inputs.weight,
    needs: inputs.needs,
    key: inputs.key,
    waitMs: inputs.waitMs,
    projectKeys: inputs.projectKeys
  })
}

/** The parent's host is full: the best other host with room, by the same scoring as `--on any`. */
export async function holdOtherHost(runtime: OrcaRuntimeService, inputs: CrossHostInputs) {
  const placed = await placeBySelector(runtime, {
    selector: { kind: 'any' },
    weight: inputs.weight,
    needs: inputs.needs,
    locality: {},
    agent: inputs.agent,
    key: inputs.key,
    accepts: async (environmentId) => environmentId !== inputs.parentEnvironmentId,
    waitMs: inputs.waitMs,
    projectKeys: inputs.projectKeys
  })
  if (placed.pin.environmentId === COORDINATOR_HOST_ID) {
    return {
      host: { environmentId: COORDINATOR_HOST_ID, name: COORDINATOR_HOST_ID },
      ...placed
    }
  }
  try {
    const server = await checkStartTarget(runtime, placed.pin.environmentId, {
      pin: placed.pin,
      refuseUntrusted: true
    })
    return { host: { environmentId: server.environmentId, name: server.name }, ...placed }
  } catch (error) {
    placed.release()
    throw error
  }
}

/**
 * A reviewer or tester on another host than its worker (arch §10, cross-host): the worker's work
 * as it is now (commits and uncommitted changes) is shared there first and checked out in a
 * detached review worktree, and the agent starts in it with its role's git limits. A tester tests
 * that copy, not the live tree. Peers always run on the worker's own host.
 */
export async function placeAttachedCopy(
  runtime: OrcaRuntimeService,
  values: Values,
  inputs: CrossHostInputs,
  target: { environmentId: string; name: string },
  hold: { release: () => void; explanation: PlacedStart['explanation'] }
): Promise<PlacedStart> {
  try {
    const source = dispatchEndpoint(runtime, inputs.parentId)
    const endpoint = await hostEndpoint(runtime, target.environmentId, source.runId)
    const shared = await relayTransfer(runtime, {
      kind: 'commits',
      fromDispatchId: inputs.parentId,
      source: source.endpoint,
      target: endpoint,
      toDispatchId: null,
      targetKey: `host:${endpoint.environmentId}`,
      includeUncommitted: true,
      resend: true,
      paths: [],
      review: true,
      reviewName: `${inputs.role === 'reviewer' ? 'Review' : 'Test'} of ${inputs.parentId}`,
      maxBytes: DEFAULT_WORKER_TRANSFER_MAX_BYTES
    })
    if (
      !shared.reviewWorkspaceId ||
      !shared.reviewPath ||
      !shared.repo ||
      !shared.ref ||
      !shared.tip
    ) {
      throw new OrchestrationError(
        'placement_refused',
        `${target.name} made no review worktree of ${inputs.parentId}'s work.`
      )
    }
    const { with: _with, role: _role, worktree: _worktree, ...rest } = values
    const explanation = hold.explanation
    return {
      values: paramsFor(
        {
          ...rest,
          worktree: `folder:${shared.reviewWorkspaceId}`,
          attachedCopy: {
            role: inputs.role,
            parentDispatchId: inputs.parentId,
            commit: shared.tip,
            path: shared.reviewPath,
            repo: shared.repo,
            ref: shared.ref
          }
        },
        target.environmentId
      ),
      release: hold.release,
      explanation: explanation && {
        ...explanation,
        chosen: explanation.chosen && {
          ...explanation.chosen,
          why: `attached to ${inputs.parentId} as ${inputs.role} on a shared copy (${shared.commitCount} commits, ${shared.bytes} bytes); ${explanation.chosen.why}`
        }
      },
      key: inputs.key,
      attach: {
        parentDispatchId: inputs.parentId,
        role: inputs.role,
        keep: values.keep === true,
        environmentId: target.environmentId,
        snapshotCommit: null,
        snapshotPath: null,
        snapshotWorkspaceId: null,
        snapshotSourcePath: null,
        snapshotRef: null
      }
    }
  } catch (error) {
    hold.release()
    throw error
  }
}
