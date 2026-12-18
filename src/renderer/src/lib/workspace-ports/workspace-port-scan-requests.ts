import { isProjectsHiddenHost } from '../../../../shared/project/catalog/hidden-projects'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isFollowableRelayedWslHost,
  relayedWslHostsSnapshot,
  relayedWslMachineContactEpoch
} from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  runWorkspacePortScanForTarget,
  type WorkspacePortScanMode
} from './workspace-port-scan-client'

export function workspacePortScanKeyForTarget(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local:all' : `environment:${target.environmentId}:all`
}

export type WorkspacePortScanRequest = {
  key: string
  result: Promise<WorkspacePortScanResult>
  isCurrent: () => boolean
  claimPublication: () => boolean
  release: () => void
}

type HostScans = {
  target: RuntimeClientTarget
  followable: boolean
  idle: boolean
  observation?: { scan: WorkspacePortScanResult; receivedAt: number }
  generation: number
  pollGeneration?: number
  pending?: {
    mode: WorkspacePortScanMode
    fresh: boolean
    queued: boolean
    request: WorkspacePortScanRequest
  }
}

const hosts = new Map<string, HostScans>()

export const WORKSPACE_PORT_SCAN_INTERVAL_MS = 30_000

export function hasFreshWorkspacePortScan(
  key: string,
  scan: WorkspacePortScanResult | undefined
): boolean {
  const observation = hosts.get(key)?.observation
  if (!observation || observation.scan !== scan) {
    return false
  }
  const age = Date.now() - observation.receivedAt
  return age >= 0 && age < WORKSPACE_PORT_SCAN_INTERVAL_MS
}

/** A returning host keeps its key, but requests from before the outage cannot publish or be joined. */
export function setWorkspacePortScanTargets(targets: readonly RuntimeClientTarget[]): void {
  const keys = new Set(targets.map(workspacePortScanKeyForTarget))
  for (const key of hosts.keys()) {
    if (!keys.has(key)) {
      hosts.delete(key)
    }
  }
  for (const target of targets) {
    const key = workspacePortScanKeyForTarget(target)
    const relay =
      target.kind === 'environment' && relayedWslHostsSnapshot().get(target.environmentId)
    const followable = !relay || isFollowableRelayedWslHost(relay)
    const host = hosts.get(key)
    const idle = Boolean(relay && relay.idle)
    // The manual request itself can wake the distro before its reply arrives.
    if (
      host?.idle &&
      followable &&
      relay &&
      host.pending?.mode === 'manual' &&
      host.pending.request.isCurrent()
    ) {
      host.followable = true
      host.idle = false
      host.pollGeneration = undefined
    } else if (host?.followable !== followable || host.idle !== idle) {
      hosts.set(key, { target, followable, idle, generation: 0 })
    }
  }
}

export function getWorkspacePortScanTargets(): RuntimeClientTarget[] {
  return Array.from(hosts.values(), ({ target }) => target)
}

export function startWorkspacePortScan(
  target: RuntimeClientTarget,
  {
    mode = 'manual',
    polling = mode === 'poll',
    remoteActivation = false,
    fresh = remoteActivation,
    holdUntilSettled = false
  }: {
    mode?: WorkspacePortScanMode
    polling?: boolean
    remoteActivation?: boolean
    fresh?: boolean
    holdUntilSettled?: boolean
  } = {}
): WorkspacePortScanRequest | null {
  const key = workspacePortScanKeyForTarget(target)
  const host = hosts.get(key)
  const hostId = getRuntimeTargetHostId(target)
  if (!host || isProjectsHiddenHost(hostId)) {
    return null
  }
  const quietManual = target.kind === 'environment' && mode === 'manual' && !fresh
  const pending = host.pending
  // Sidebar and activation effects can run in either order. Only the sidebar may wake the host.
  if (
    pending?.queued &&
    pending.request.isCurrent() &&
    ((remoteActivation && pending.mode === 'manual') || (quietManual && pending.mode !== 'manual'))
  ) {
    pending.mode = 'manual'
    pending.fresh = false
    host.pollGeneration = host.generation
    return pending.request
  }
  // Even a previous activation can predate the workspace. Only an explicit refresh takes priority.
  const deferToPending = remoteActivation
    ? pending?.mode === 'manual' && pending.fresh
    : !fresh || (polling && pending?.fresh)
  if (pending?.request.isCurrent() && deferToPending) {
    // The opener can close before the result. Each caller decides whether to publish.
    const joinQuiet = pending.mode === 'manual' && !pending.fresh
    if (pending.mode === mode || joinQuiet) {
      if (polling) {
        host.pollGeneration = host.generation
      }
      return pending.request
    }
    if (pending.mode === 'manual') {
      return null
    }
  }
  const generation = ++host.generation
  const relay = target.kind === 'environment' && relayedWslHostsSnapshot().get(target.environmentId)
  const contactEpoch = relay && relayedWslMachineContactEpoch(relay.pairedEnvironmentId)
  // A quiet scan can be cancelled on close. Keep the poll publishable until the replacement commits.
  if (polling || fresh) {
    host.pollGeneration = polling ? generation : undefined
  }
  const isCurrent = (): boolean =>
    hosts.get(key) === host &&
    (!relay || contactEpoch === relayedWslMachineContactEpoch(relay.pairedEnvironmentId)) &&
    (host.generation === generation || host.pollGeneration === generation) &&
    !isProjectsHiddenHost(hostId)
  const release = (): void => {
    if (host.generation === generation) {
      host.pending = undefined
    }
  }
  const queued = remoteActivation || quietManual
  const result = queued
    ? Promise.resolve().then<WorkspacePortScanResult>(() => {
        next.queued = false
        if (!isCurrent()) {
          return { platform: 'unknown', scannedAt: Date.now(), ports: [], skipped: true }
        }
        return runWorkspacePortScanForTarget(target, undefined, next.mode, next.fresh)
      })
    : runWorkspacePortScanForTarget(target, undefined, mode, fresh)
  const request: WorkspacePortScanRequest = {
    key,
    isCurrent,
    claimPublication: () => {
      if (host.generation !== generation || !isCurrent()) {
        return false
      }
      host.pollGeneration = undefined
      return true
    },
    release,
    result: result
      .then(
        (scan) => {
          // Remote clocks can differ. Only reuse a successful reply still published for this host.
          if (isCurrent()) {
            host.observation =
              scan.skipped || scan.unavailableReason ? undefined : { scan, receivedAt: Date.now() }
          }
          return scan
        },
        (error) => {
          if (isCurrent()) {
            host.observation = undefined
          }
          throw error
        }
      )
      .finally(() => {
        if (!holdUntilSettled) {
          release()
        }
      })
  }
  const next = { mode, fresh, queued, request }
  host.pending = next
  return request
}
