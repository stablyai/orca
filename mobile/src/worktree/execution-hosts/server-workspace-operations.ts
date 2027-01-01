import * as z from 'zod'
import type {
  ExecutionHostHealth,
  ExecutionHostVmState
} from '#shared/execution-host/execution-host-health'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeHostBlockedReason } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  MOBILE_RELAY_HOST_WORKTREES_METHOD,
  MOBILE_RELAY_HOSTS_LIST_METHOD,
  type MobileRelayHost,
  type MobileRelayHostRelay
} from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { worktreeCatalogSchema } from '../catalog/worktree-catalog-reply-schema'

const HEALTH = [
  'local',
  'available',
  'connecting',
  'blocked',
  'disconnected',
  'error'
] as const satisfies readonly ExecutionHostHealth[]
const VM_STATES = [
  'provisioning',
  'suspended',
  'waking',
  'resume_failed',
  'provision_failed'
] as const satisfies readonly ExecutionHostVmState[]
const RELAY = [
  'ready',
  'update-needed',
  'unavailable'
] as const satisfies readonly MobileRelayHostRelay[]
const BLOCKED_REASONS = [
  'access-revoked',
  'server-replaced',
  'incompatible'
] as const satisfies readonly RuntimeHostBlockedReason[]

const runtimeHostIdSchema = z.custom<`runtime:${string}`>(
  (value) => typeof value === 'string' && parseExecutionHostId(value)?.kind === 'runtime'
)

// New desktop union arms must not discard the entire server entry.
const relayHostSchema = z.looseObject({
  hostId: runtimeHostIdSchema,
  label: z.string(),
  health: z.enum(HEALTH).catch('error'),
  relay: z.enum(RELAY).catch('unavailable'),
  blockedReason: z.enum(BLOCKED_REASONS).optional().catch(undefined),
  stoppedOnDesktop: z.literal(true).optional().catch(undefined),
  unavailableOnDesktop: z.literal(true).optional().catch(undefined),
  installationId: z.string().optional().catch(undefined),
  runtimeId: z.string().max(128).optional().catch(undefined),
  rowChanges: z.literal(true).optional().catch(undefined),
  sleepAwareEmptyChats: z.literal(true).optional().catch(undefined),
  managedOverSsh: z.literal(true).optional().catch(undefined),
  vmState: z.enum(VM_STATES).optional().catch(undefined),
  wsl: z
    .object({ distro: z.string(), clientsNeedUpdate: z.literal(true).optional().catch(undefined) })
    .optional()
    .catch(undefined),
  bots: z.number().int().nonnegative().optional().catch(undefined)
}) satisfies z.ZodType<MobileRelayHost>

export const relayHostsListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'mobileRelay.hosts-or-skip',
    method: MOBILE_RELAY_HOSTS_LIST_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'relay-hosts',
      z.looseObject({ hosts: z.array(z.unknown()) }).transform(({ hosts }) =>
        hosts.flatMap((host) => {
          const parsed = relayHostSchema.safeParse(host)
          return parsed.success ? [parsed.data] : []
        })
      )
    )
  })
)

// worktrees: null means the desktop has not fetched the server’s rows yet.
export const relayHostWorktreesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'mobileRelay.host-worktrees-or-skip',
    method: MOBILE_RELAY_HOST_WORKTREES_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'relay-host-worktrees',
      z.looseObject({ worktrees: z.array(z.unknown()).nullable() })
    )
  })
)

// Snapshot replies may be unchanged or a row delta, so no field is required here.
export const relayHostWorktreeSnapshotRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'mobileRelay.host-worktree-snapshot-or-skip',
    method: MOBILE_RELAY_HOST_WORKTREES_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('relay-host-worktree-snapshot', worktreeCatalogSchema)
  })
)
