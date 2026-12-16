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
  claimPublication: () => boolean
  release: () => void
}

type HostScans = {
  target: RuntimeClientTarget
  generation: number
  pollGeneration?: number
  pending?: { mode: WorkspacePortScanMode; fresh: boolean; request: WorkspacePortScanRequest }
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
  {
    mode = 'manual',
    polling = mode === 'poll',
    fresh = false,
    holdUntilSettled = false
  }: {
    mode?: WorkspacePortScanMode
    polling?: boolean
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
  // Only coalesce with the latest scan. Explicit refreshes must observe changes since opening.
  if (host.pending && (!fresh || (polling && host.pending.fresh))) {
    // A quiet opener can disappear before the result. Give the poll its own publication path.
    const joinQuiet = polling && host.pending.mode === 'manual' && !host.pending.fresh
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
  // A quiet scan can be cancelled on close. Keep the poll publishable until the replacement commits.
  if (polling || fresh) {
    host.pollGeneration = polling ? generation : undefined
  }
  const isCurrent = (): boolean =>
    hosts.get(key) === host &&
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
