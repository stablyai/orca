import type { CommandHandler } from '../dispatch/dispatch'
import { ORCHESTRATION_HOST_HANDLERS } from './hosts/host-registry-handlers'
import { ORCHESTRATION_JOB_HANDLERS } from './hosts/host-job-handlers'
import { ORCHESTRATION_POOL_HANDLERS } from './hosts/host-pool-handlers'
import { ORCHESTRATION_SERVER_LEASE_HANDLERS } from './servers/server-lease-handlers'
import { ORCHESTRATION_FLEET_SWITCH_HANDLERS } from './hosts/fleet-switch-handlers'
import { ORCHESTRATION_HOST_ROLE_HANDLERS } from './hosts/host-role-handlers'
import { ORCHESTRATION_TRANSFER_HANDLERS } from './workers/worker-transfer-handlers'

/** Commands about the hosts of a fleet: leases, the host registry, jobs and pools. */
export const ORCHESTRATION_FLEET_HANDLERS: Record<string, CommandHandler> = {
  ...ORCHESTRATION_SERVER_LEASE_HANDLERS,
  ...ORCHESTRATION_HOST_HANDLERS,
  ...ORCHESTRATION_JOB_HANDLERS,
  ...ORCHESTRATION_POOL_HANDLERS,
  ...ORCHESTRATION_FLEET_SWITCH_HANDLERS,
  ...ORCHESTRATION_HOST_ROLE_HANDLERS,
  ...ORCHESTRATION_TRANSFER_HANDLERS
}
