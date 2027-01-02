import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import { OrchestrationError } from '../orchestration-error'
import { remoteForwardKey } from '../federation/remote-owned/remote-forward-caller'
import { findHostPlacement } from '../db/hosts/host-placement-store'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import {
  HostSelectorError,
  parseHostSelector,
  type HostSelector
} from '#shared/orchestration/hosts/host-selector'
import { NO_HOLD } from './host-placement-holds'
import { checkStartTarget, hostLendsSelectedAccount } from './host-start-target'
import { placeBySelector } from './host-start-placement'
import { startNeeds } from './host-start-needs'
import { observedRamMib } from '../db/hosts/work-usage-store'
import { placeAttachedStart } from './host-attach-placement'
import { paramsFor, placeOnNamedHost, type PlacedStart } from './host-named-placement'
import { reportsLogins } from '#shared/orchestration/hosts/host-agent-fit'
import { projectKeysOf } from './project-worker-limit'
import { WORKER_ACCOUNT_SELECTED } from '#shared/orchestration/worker-accounts/worker-account-grant'
import {
  ON_DEMAND_DEFAULT_WAIT_MS,
  selectorOnDemandPool
} from '../worker-join/pool-manager/on-demand-pool-placement'

type Values = Record<string, unknown>
type PlacementContext = Pick<
  RpcContext,
  'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

function parseOn(on: string): HostSelector {
  try {
    return parseHostSelector(on)
  } catch (error) {
    if (error instanceof HostSelectorError) {
      throw new OrchestrationError('invalid_argument', `--on ${on}: ${error.message}`, {
        effectsApplied: false
      })
    }
    throw error
  }
}

/** A host that takes lent logins runs on the selected account unless the start named one. */
function withLentAccount(
  runtime: OrcaRuntimeService,
  values: Values,
  server: OrchestrationWorkerServer | null
): Values {
  const agent = typeof values.agent === 'string' ? values.agent : null
  return values.account === undefined &&
    server &&
    reportsLogins(agent) &&
    hostLendsSelectedAccount(runtime, server)
    ? { ...values, account: WORKER_ACCOUNT_SELECTED }
    : values
}

/** The caller's workspace a new-child start grows from (its project's other workers rank first). */
function newChildWorkspace(values: Values, ctx: PlacementContext): string | null {
  const caller = ctx.orchestrationCaller
  return values.worktree === 'new-child' && caller && caller.kind !== 'peer'
    ? caller.workspaceId
    : null
}

/**
 * Turns a start's `--on` into the host it runs on: `local` runs it here, a name stays that server,
 * and a selector picks the best live host for the work's weight, needs and agent. Either way the
 * host must have room for the work's needs. A retry of the same request goes to the host (and
 * pairing) its first try was placed on, so a start is never sent to two hosts. Every target is
 * checked before anything is sent: a host that left is refused.
 */
export async function placeWorkerStart(
  runtime: OrcaRuntimeService,
  values: Values,
  ctx: PlacementContext,
  requestId: string | undefined
): Promise<PlacedStart> {
  if (typeof values.with === 'string' && values.with) {
    return placeAttachedStart(runtime, values, ctx, requestId)
  }
  const on = typeof values.on === 'string' ? values.on : undefined
  if (on === undefined) {
    return { values, release: NO_HOLD }
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { weight, needs, source } = startNeeds(values, (kind) => observedRamMib(db, kind))
  const agent = typeof values.agent === 'string' ? values.agent : null
  const selector = parseOn(on)
  const asked = typeof values.queueMs === 'number' ? values.queueMs : undefined
  // A start on an on-demand pool waits for its pod unless it said otherwise.
  const waitMs = asked ?? (selectorOnDemandPool(runtime, selector) ? ON_DEMAND_DEFAULT_WAIT_MS : 0)
  const from = typeof values.from === 'string' ? values.from : undefined
  const key = remoteForwardKey(runtime, ctx, from, requestId)?.key
  if (selector.kind === 'host') {
    const server =
      selector.name === COORDINATOR_HOST_ID
        ? null
        : await checkStartTarget(runtime, selector.name, {
            agent,
            refuseUntrusted: true,
            viaCoordinatorAccount: typeof values.account === 'string'
          })
    const environmentId = server?.environmentId ?? COORDINATOR_HOST_ID
    const named = await placeOnNamedHost(runtime, {
      environmentId,
      name: server?.name ?? COORDINATOR_HOST_ID,
      weight,
      needs,
      key,
      waitMs,
      projectKeys: projectKeysOf(runtime.parts.orchestration.getOrchestrationDb(), values)
    })
    return {
      values: paramsFor(withLentAccount(runtime, values, server), environmentId),
      ...named,
      key
    }
  }
  const earlier = key
    ? findHostPlacement(runtime.parts.orchestration.getOrchestrationDb(), key)
    : null
  const placed = earlier
    ? { pin: earlier, release: NO_HOLD, note: undefined, explanation: undefined }
    : await placeBySelector(runtime, {
        selector,
        weight,
        needs,
        locality: {
          hostRepo: typeof values.repo === 'string' ? values.repo : null,
          callerWorktree: newChildWorkspace(values, ctx)
        },
        agent,
        key,
        waitMs,
        prefer: typeof values.prefer === 'string' ? values.prefer : undefined,
        sizeSource: source,
        viaCoordinatorAccount: typeof values.account === 'string' && reportsLogins(agent),
        projectKeys: projectKeysOf(runtime.parts.orchestration.getOrchestrationDb(), values)
      })
  try {
    const server =
      placed.pin.environmentId === COORDINATOR_HOST_ID
        ? null
        : await checkStartTarget(runtime, placed.pin.environmentId, { pin: placed.pin })
    return {
      values: paramsFor(withLentAccount(runtime, values, server), placed.pin.environmentId),
      release: placed.release,
      note: placed.note,
      explanation: placed.explanation,
      key
    }
  } catch (error) {
    placed.release()
    throw error
  }
}
