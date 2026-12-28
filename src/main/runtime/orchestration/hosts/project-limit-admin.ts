import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { OrchestrationError } from '../orchestration-error'
import { isPersonCaller } from '../../rpc/methods/orchestration/access/worker-approval-access'
import { listProjectLimits, writeProjectLimit } from '../db/hosts/host-work-needs-store'
import type { ProjectLimitSetParams } from '#shared/rpc-contract/orchestration/orchestration-host-registry-params'
import { projectKeysFor, projectWorkerCount, strictestProjectLimit } from './project-worker-limit'

type SetParams = ReturnType<typeof ProjectLimitSetParams.parse>

export type ProjectLimitStatus = { projectKey: string; maxWorkers: number; running: number }

/**
 * Sets (or with null removes) a project's cap on workers at once. A limit protects the owner's
 * machines from fan-out, so the CLI and agents may only tighten it (set a lower one, or one where
 * none was); raising or removing it is a person's act in the app or on a phone, as raising trust
 * is. A paired Orca never.
 */
export function setProjectLimit(
  runtime: OrcaRuntimeService,
  params: SetParams,
  ctx: Pick<RpcContext, 'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'>
): ProjectLimitStatus | { projectKey: string; removed: true } {
  if (ctx.orchestrationCaller?.kind === 'peer') {
    throw new OrchestrationError('forbidden', 'A paired Orca cannot change this Orca’s limits.')
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const keys = projectKeysFor(db, params.repo)
  const projectKey = keys[0]
  const current = strictestProjectLimit(db, keys)?.max ?? null
  const tightens = params.maxWorkers !== null && (current === null || params.maxWorkers <= current)
  if (!tightens && !isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'forbidden',
      `Raising or removing ${projectKey}'s worker limit is done by a person in the Orca app or on a paired phone; the CLI and agents can only lower it. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  // Under every key the repo counts under, so another spelling or a removed link escapes nothing.
  for (const key of keys) {
    writeProjectLimit(db, key, params.maxWorkers)
  }
  return params.maxWorkers === null
    ? { projectKey, removed: true }
    : { projectKey, maxWorkers: params.maxWorkers, running: projectWorkerCount(db, projectKey) }
}

/** Every project limit with the workers it counts now. */
export function listProjectLimitStatus(runtime: OrcaRuntimeService): {
  projects: ProjectLimitStatus[]
} {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  return {
    projects: listProjectLimits(db).map((limit) => ({
      ...limit,
      running: projectWorkerCount(db, limit.projectKey)
    }))
  }
}
