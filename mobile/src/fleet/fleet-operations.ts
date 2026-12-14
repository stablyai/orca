import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import {
  HOST_CLASSES,
  HOST_TRUST_TIERS
} from '../../../src/shared/orchestration/hosts/host-registry-contract'

// The coordinator's own contract; only the outer shape is read here (see readFleetSnapshot).
export const fleetSnapshotRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-snapshot',
    method: 'orchestration.fleetSnapshot',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-snapshot', z.unknown())
  })
)

export const fleetRefresh = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-refresh',
    method: 'orchestration.fleetRefresh',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-refresh', z.unknown())
  })
)

export const fleetHostDrain = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-drain',
    method: 'orchestration.fleetHostDrain',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'fleet-drain-plan',
      z.object({
        plan: z.array(
          z.object({
            dispatchId: z.string(),
            title: z.string().nullable(),
            to: z.string().nullable(),
            why: z.string().nullable()
          })
        ),
        jobs: z.array(z.object({ jobId: z.string(), command: z.string() }).passthrough())
      })
    )
  })
)

export const fleetHostUndrain = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-undrain',
    method: 'orchestration.fleetHostUndrain',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-undrain', z.unknown())
  })
)

export const fleetHostAway = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-away',
    method: 'orchestration.fleetHostAway',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-away', z.unknown())
  })
)

export const fleetWorkerMove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-worker-move',
    method: 'orchestration.fleetWorkerMove',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-move', z.unknown())
  })
)

export const fleetWorkerMoveCancel = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-worker-move-cancel',
    method: 'orchestration.fleetWorkerMoveCancel',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-move-cancel', z.unknown())
  })
)

export const fleetWorkerContinueOn = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-worker-continue-on',
    method: 'orchestration.fleetWorkerContinueOn',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-continue-on', z.object({ state: z.string() }).passthrough())
  })
)

export const fleetPoolSuspendIdle = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-pool-suspend-idle',
    method: 'orchestration.fleetPoolSuspendIdle',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-suspend-idle', z.unknown())
  })
)

export const fleetHostSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-set',
    method: 'orchestration.hostSet',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-set', z.unknown())
  })
)

export const fleetProjectLimitSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-project-limit-set',
    method: 'orchestration.projectLimitSet',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-project-limit-set', z.unknown())
  })
)

// A host's own workspace list, read for the agents it runs; only its outer shape is checked here.
export const fleetHostAgentsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.fleet-host-agents',
    method: 'worktree.ps',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-agents', z.unknown())
  })
)

export const fleetHostUseAsWorker = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-use-as-worker',
    method: 'orchestration.fleetHostUseAsWorker',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-role', z.unknown())
  })
)

export const fleetHostStopWorker = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-stop-worker',
    method: 'orchestration.fleetHostStopWorker',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-role', z.unknown())
  })
)

// Interpreted only on success: a refusal's code (host_busy) is read off the raw reply.
export const hostRemove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.host-remove',
    method: 'orchestration.hostRemove',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'host-removed',
      z.object({ environmentId: z.string(), name: z.string() }).passthrough()
    )
  })
)

// Only what the session header's host chip reads of the coordinator's host registry.
export const fleetHostRegistryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.host-list',
    method: 'orchestration.hostList',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'host-list',
      z.object({
        hosts: z.array(
          z
            .object({
              environmentId: z.string(),
              hostClass: z.enum(HOST_CLASSES),
              labels: z.record(z.string(), z.string()),
              trust: z.enum(HOST_TRUST_TIERS)
            })
            .passthrough()
        )
      })
    )
  })
)

// One host's usage by workspace; the reply is checked with the shared snapshot parser.
export const fleetHostMemoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-memory',
    method: 'orchestration.fleetHostMemory',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-memory', z.unknown())
  })
)

// A paired computer's own usage by workspace, in the same shape; it needs no Fleet.
export const hostOwnMemoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'diagnostics.memory',
    method: 'diagnostics.memory',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('host-own-memory', z.unknown())
  })
)

// Read with readFleetHostReclaimScan; the coordinator scans the host when a person opens it.
export const fleetHostReclaimScan = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-reclaim-scan',
    method: 'orchestration.fleetHostReclaimScan',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-reclaim-scan', z.unknown())
  })
)

export const fleetHostReclaimApply = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-reclaim-apply',
    method: 'orchestration.fleetHostReclaimApply',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-reclaim-apply', z.unknown())
  })
)

// The coordinator's own contract; only the outer shape is read here (see readFleetHistoryReply).
export const fleetHistoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-history',
    method: 'orchestration.fleetHistory',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-history', z.unknown())
  })
)

// The bot and automation editors' "Runs on" choices; fleetOn false hides the row.
export const runsOnChoicesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.runs-on-choices',
    method: 'orchestration.runsOnChoices',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'runs-on-choices',
      z.object({
        fleetOn: z.boolean(),
        choices: z.array(
          z.object({
            kind: z.enum(['here', 'host', 'servers', 'pool', 'any']),
            on: z.string().nullable(),
            name: z.string().optional()
          })
        )
      })
    )
  })
)

// One host's last hour of samples, from the coordinator's memory; no host is asked.
export const fleetHostResourceHistoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.fleet-host-resource-history',
    method: 'orchestration.fleetHostResourceHistory',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fleet-host-resource-history', z.unknown())
  })
)
