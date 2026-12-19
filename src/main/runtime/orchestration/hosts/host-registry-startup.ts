import type { OrcaRuntimeService } from '../../orca-runtime'
import { reconcileJobs } from './host-job'
import { installHostLivenessHooks } from './host-liveness-hooks'
import { reconcilePools } from './pools/host-pool-startup'
import { armGatewayCertRenewal } from './credential-gateway/gateway-client-issuer'
import { installAttachedLifecycle } from '../workers/attach/attached-lifecycle'
import { onWorkerSettled } from '../db/worker-dispatch/worker-settle-observers'
import { noteRoomFreed } from './host-placement-wait'
import { armWorkUsageSampler } from './work-usage-sampler'
import { armFleetHostSampler } from '../fleet-dashboard/fleet-refresh'

let wakesInstalled = false

/** At coordinator startup: liveness learns the registry's hosts, open jobs are followed again,
 *  pool members left mid-step are carried on and gateway certificates are renewed when due. */
export async function reconcileHostRegistry(runtime: OrcaRuntimeService): Promise<void> {
  installHostLivenessHooks(runtime)
  installAttachedLifecycle(runtime)
  if (!wakesInstalled) {
    wakesInstalled = true
    // A worker that ends frees its place: starts waiting with --queue-ms try again now.
    onWorkerSettled(() => noteRoomFreed())
  }
  armGatewayCertRenewal(runtime)
  armWorkUsageSampler(runtime)
  armFleetHostSampler(runtime)
  await Promise.all([reconcileJobs(runtime), reconcilePools(runtime)])
}
