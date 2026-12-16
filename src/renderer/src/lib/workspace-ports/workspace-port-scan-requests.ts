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
  generation: number
  pollGeneration?: number
  pending?: { mode: WorkspacePortScanMode; fresh: boolean; request: WorkspacePortScanRequest }
}

const hosts = new Map<string, HostScans>()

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
  // Even a previous activation can predate the workspace. Only an explicit refresh takes priority.
  const deferToPending = remoteActivation
    ? host.pending?.mode === 'manual' && host.pending.fresh
    : !fresh || (polling && host.pending?.fresh)
  if (host.pending?.request.isCurrent() && deferToPending) {
    // The opener can close before the result. Each caller decides whether to publish.
    const joinQuiet = host.pending.mode === 'manual' && !host.pending.fresh
    if (host.pending.mode === mode || joinQuiet) {
      if (polling) {
        host.pollGeneration = host.generation
      }
      return host.pending.request
    }
    if (host.pending.mode === 'manual') {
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
  const request = {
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
    result: runWorkspacePortScanForTarget(target, undefined, mode, fresh).finally(() => {
      if (!holdUntilSettled) {
        release()
      }
    })
  }
  host.pending = { mode, fresh, request }
  return request
}
