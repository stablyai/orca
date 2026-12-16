import { isProjectsHiddenHost } from '../../../../shared/project/catalog/hidden-projects'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
}

type HostScans = {
  target: RuntimeClientTarget
  generation: number
  pending?: { mode: WorkspacePortScanMode; request: WorkspacePortScanRequest }
}

const hosts = new Map<string, HostScans>()

/** Removing the host invalidates its requests even if the same key is immediately re-added. */
export function setWorkspacePortScanTargets(targets: readonly RuntimeClientTarget[]): void {
  const keys = new Set(targets.map(workspacePortScanKeyForTarget))
  for (const key of hosts.keys()) {
    if (!keys.has(key)) {
      hosts.delete(key)
    }
  }
  for (const target of targets) {
    const key = workspacePortScanKeyForTarget(target)
    if (!hosts.has(key)) {
      hosts.set(key, { target, generation: 0 })
    }
  }
}

export function getWorkspacePortScanTargets(): RuntimeClientTarget[] {
  return Array.from(hosts.values(), ({ target }) => target)
}

export function startWorkspacePortScan(
  target: RuntimeClientTarget,
  { mode = 'manual', fresh = false }: { mode?: WorkspacePortScanMode; fresh?: boolean } = {}
): WorkspacePortScanRequest | null {
  const key = workspacePortScanKeyForTarget(target)
  const host = hosts.get(key)
  const hostId = getRuntimeTargetHostId(target)
  if (!host || isProjectsHiddenHost(hostId)) {
    return null
  }
  // Only coalesce with the latest scan. Explicit refreshes must observe changes since opening.
  if (!fresh && host.pending?.mode === mode) {
    return host.pending.request
  }
  const generation = ++host.generation
  const request = {
    key,
    isCurrent: () =>
      hosts.get(key) === host && host.generation === generation && !isProjectsHiddenHost(hostId),
    result: runWorkspacePortScanForTarget(target, undefined, mode).finally(() => {
      if (host.generation === generation) {
        host.pending = undefined
      }
    })
  }
  host.pending = { mode, request }
  return request
}
