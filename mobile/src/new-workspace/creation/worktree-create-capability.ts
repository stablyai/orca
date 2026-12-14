import { useCallback, useEffect, useRef, useState } from 'react'
import {
  readAgentLaunchSupport,
  type AgentLaunchSupport
} from '../../session/agent-launch/agent-launch-request'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { readMobileRuntimeHostPlatform } from '../../transport/connection/mobile-runtime-host-platform'
import { worktreeCreateCapabilityRead } from './mobile-workspace-create-operations'
import { MOBILE_TASKS_CAPABILITY } from '../../tasks/screen-state/mobile-tasks-capability'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS,
  resolveWorktreeCreateIdempotencySupport,
  type WorktreeCreateIdempotencySupport
} from './worktree-create-idempotency-policy'

// Older hosts strip clientMutationId; never replay ambiguous creates without advertised idempotency.
export const MOBILE_WORKTREE_CREATE_IDEMPOTENCY_CAPABILITY = 'worktree.create-idempotency.v1'

const STATUS_CUTOVER_MAX_RETRIES = 5

export type NewWorktreeRuntimeCapabilities = {
  tasksSupported: boolean
  worktreeCreateIdempotency: WorktreeCreateIdempotencySupport | false
  agentLaunch: AgentLaunchSupport | false
  branchIntentV2: boolean
  branchIntentV2Request: boolean
  hostPlatform: NodeJS.Platform | null
  /** The host runs structured chats and New workspace's create can carry a Chat or CLI pick. */
  structuredChat: boolean
}

// Settle the replay-safe status probe before create, independently of slower provider probes.
export async function readNewWorktreeRuntimeCapabilities(
  client: RpcClient
): Promise<NewWorktreeRuntimeCapabilities | null> {
  for (let migrationRetry = 0; ; migrationRetry += 1) {
    try {
      const status = worktreeCreateCapabilityRead.interpret(
        await worktreeCreateCapabilityRead.request(client)
      )
      if (!status.accepted) {
        return null
      }
      const result = status.value
      const capabilities = result.capabilities ?? []
      const supportsIdempotency = capabilities.includes(
        MOBILE_WORKTREE_CREATE_IDEMPOTENCY_CAPABILITY
      )
      const supportsReplayOnly = capabilities.includes(
        WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
      )
      const advertisedIdempotency = result.worktreeCreateIdempotency
      const agentLaunch = readAgentLaunchSupport(capabilities)
      const idempotencyPolicy =
        advertisedIdempotency === undefined
          ? { dedupeTtlMs: WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS }
          : advertisedIdempotency !== null &&
              typeof advertisedIdempotency === 'object' &&
              !Array.isArray(advertisedIdempotency)
            ? resolveWorktreeCreateIdempotencySupport(
                'dedupeTtlMs' in advertisedIdempotency
                  ? advertisedIdempotency.dedupeTtlMs
                  : undefined
              )
            : { dedupeTtlMs: 0 }
      return {
        tasksSupported: capabilities.includes(MOBILE_TASKS_CAPABILITY),
        agentLaunch,
        branchIntentV2: capabilities.includes(WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY),
        branchIntentV2Request: capabilities.includes(
          WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
        ),
        worktreeCreateIdempotency: supportsIdempotency
          ? supportsReplayOnly
            ? { ...idempotencyPolicy, replayOnly: true }
            : idempotencyPolicy
          : false,
        hostPlatform: readMobileRuntimeHostPlatform(result),
        // Why also agent.launch with setup-trust reports: only that route carries the Chat or CLI
        // pick; without either, the create falls back to worktree.create and drops it.
        structuredChat:
          capabilities.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY) &&
          agentLaunch !== false &&
          agentLaunch.reportsSetupTrustMismatch === true
      }
    } catch (error) {
      if (!isLogicalClientCutoverError(error) || migrationRetry >= STATUS_CUTOVER_MAX_RETRIES) {
        return null
      }
    }
  }
}

export function useNewWorktreeRuntimeCapabilities(
  client: RpcClient | null,
  enabled: boolean
): {
  tasksSupported: boolean
  hostPlatform: NodeJS.Platform | null
  structuredChat: boolean
  getWorktreeCreateCutoverSupport: () => Promise<WorktreeCreateIdempotencySupport | false>
  getAgentLaunchSupport: () => Promise<AgentLaunchSupport | false>
  getBranchIntentSupport: (intent: 'open-existing-v2' | 'create-new') => Promise<boolean>
} {
  const [capabilityState, setCapabilityState] = useState<{
    client: RpcClient
    generation: number | undefined
    connectedAt: number | null | undefined
    capabilities: NewWorktreeRuntimeCapabilities
  } | null>(null)
  const capabilityProbeRef = useRef<{
    client: RpcClient | null
    generation: number | undefined
    connectedAt: number | null | undefined
    promise: Promise<NewWorktreeRuntimeCapabilities | null>
  } | null>(null)
  const getCapabilities = useCallback(async (): Promise<NewWorktreeRuntimeCapabilities | null> => {
    for (;;) {
      const generation = client?.getGeneration?.()
      const connectedAt = client?.getLastConnectedAt()
      let probe = capabilityProbeRef.current
      if (
        !probe ||
        probe.client !== client ||
        probe.generation !== generation ||
        probe.connectedAt !== connectedAt
      ) {
        // Queued creates can precede passive effects; share the same status barrier.
        probe = {
          client,
          generation,
          connectedAt,
          promise: client ? readNewWorktreeRuntimeCapabilities(client) : Promise.resolve(null)
        }
        capabilityProbeRef.current = probe
      }
      const capabilities = await probe.promise
      const current = capabilityProbeRef.current
      if (
        current === probe &&
        client?.getGeneration?.() === generation &&
        client?.getLastConnectedAt() === connectedAt
      ) {
        if (!capabilities) {
          // Probe failure does not establish missing host support.
          capabilityProbeRef.current = null
        }
        return capabilities
      }
      // A reconnect or path switch keeps the host; wait for the current connection's answer.
      if (current?.client !== client) {
        return null
      }
    }
  }, [client])

  useEffect(() => {
    if (capabilityProbeRef.current?.client !== client) {
      capabilityProbeRef.current = null
    }
  }, [client])

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Cleanup cancels the timer and fences async rearming.
  useEffect(() => {
    if (!enabled || !client) {
      return
    }
    let stale = false
    let refreshVersion = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let retryDelay = 1_000
    const refresh = async () => {
      if (stale) {
        return
      }
      const version = ++refreshVersion
      clearTimeout(retry)
      const capabilities = await getCapabilities()
      if (stale || version !== refreshVersion) {
        return
      }
      if (capabilities) {
        setCapabilityState({
          client,
          generation: client.getGeneration?.(),
          connectedAt: client.getLastConnectedAt(),
          capabilities
        })
        retryDelay = 1_000
      }
      if (!capabilityProbeRef.current && client.getState() === 'connected') {
        retry = setTimeout(() => void refresh(), retryDelay)
        retryDelay = Math.min(retryDelay * 2, 30_000)
      }
    }
    const unsubscribe = client.onStateChange((state) => {
      if (state === 'connected') {
        setCapabilityState(null)
        capabilityProbeRef.current = null
        void refresh()
      }
    })
    void refresh()
    return () => {
      stale = true
      clearTimeout(retry)
      unsubscribe()
    }
  }, [client, enabled, getCapabilities])

  const getWorktreeCreateCutoverSupport = useCallback(
    () =>
      getCapabilities().then((capabilities) => capabilities?.worktreeCreateIdempotency ?? false),
    [getCapabilities]
  )
  const getAgentLaunchSupport = useCallback(
    () => getCapabilities().then((capabilities) => capabilities?.agentLaunch ?? false),
    [getCapabilities]
  )
  const getBranchIntentSupport = useCallback(
    (intent: 'open-existing-v2' | 'create-new') =>
      getCapabilities().then((capabilities) =>
        intent === 'open-existing-v2'
          ? capabilities?.branchIntentV2Request === true
          : capabilities?.branchIntentV2 === true
      ),
    [getCapabilities]
  )
  const capabilities =
    capabilityState?.client === client &&
    capabilityState?.generation === client?.getGeneration?.() &&
    capabilityState?.connectedAt === client?.getLastConnectedAt()
      ? capabilityState?.capabilities
      : null
  return {
    tasksSupported: capabilities?.tasksSupported ?? false,
    hostPlatform: capabilities?.hostPlatform ?? null,
    structuredChat: capabilities?.structuredChat ?? false,
    getWorktreeCreateCutoverSupport,
    getAgentLaunchSupport,
    getBranchIntentSupport
  }
}
