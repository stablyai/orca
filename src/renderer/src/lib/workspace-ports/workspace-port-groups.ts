import { hostAuthorityFromOperationRoute } from '../../../../shared/execution-host/host-authority'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  getRuntimeTargetHostId,
  hostRouteForAuthority
} from '@/runtime/rpc/targets/runtime-client-target'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { workspacePortHostForScanKey } from './workspace-port-host-availability'
import { compareDisplayName } from '../../../../shared/worktree/display-name-order'
import type {
  WorkspacePort,
  WorkspacePortScanResult
} from '../../../../shared/workspace/ports/workspace-ports'

type OwnedPort = Extract<WorkspacePort, { kind: 'workspace' }>

type PortSource = {
  key: string
  scanKey: string
  runtimeTarget: RuntimeClientTarget
}

export type WorkspacePortGroup = PortSource & {
  worktreeId: string
  displayName: string
  ports: OwnedPort[]
}

const portsByWorktreeCache = new WeakMap<WorkspacePortScanResult, Map<string, OwnedPort[]>>()
const EMPTY_PORTS_BY_WORKTREE = new Map<string, OwnedPort[]>()

function comparePorts(a: WorkspacePort, b: WorkspacePort): number {
  return a.port - b.port || (a.processName ?? '').localeCompare(b.processName ?? '')
}

/** Only a row on the scanned endpoint itself can own one of its listeners. */
export function workspacePortTargetForWorktree(
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>,
  repo: Pick<Repo, 'executionHostId' | 'connectionId'> | undefined
): RuntimeClientTarget | null {
  const authority = hostAuthorityFromOperationRoute({
    executionHostId: worktree.hostId ?? (repo ? getRepoExecutionHostId(repo) : null),
    runtimeEnvironmentId: worktree.runtimeOwnerEnvironmentId ?? null
  })
  return authority && authority !== 'contradictory' && authority.at === 'local'
    ? hostRouteForAuthority(authority).target
    : null
}

export function getWorkspacePortsByWorktreeId(
  scan: WorkspacePortScanResult | null | undefined
): Map<string, OwnedPort[]> {
  if (!scan) {
    return EMPTY_PORTS_BY_WORKTREE
  }
  const cached = portsByWorktreeCache.get(scan)
  if (cached) {
    return cached
  }
  const grouped = new Map<string, OwnedPort[]>()
  for (const port of scan.ports) {
    if (port.kind !== 'workspace') {
      continue
    }
    const current = grouped.get(port.owner.worktreeId)
    if (current) {
      current.push(port)
    } else {
      grouped.set(port.owner.worktreeId, [port])
    }
  }
  for (const ports of grouped.values()) {
    ports.sort(comparePorts)
  }
  portsByWorktreeCache.set(scan, grouped)
  return grouped
}

export function getWorkspacePortGroups(
  scansByKey: Record<string, WorkspacePortScanResult>
): WorkspacePortGroup[] {
  const groups: WorkspacePortGroup[] = []
  for (const [scanKey, scan] of Object.entries(scansByKey)) {
    const runtimeTarget = workspacePortHostForScanKey(scanKey)
    if (runtimeTarget.kind === 'unknown') {
      continue
    }
    const hostId = getRuntimeTargetHostId(runtimeTarget)
    for (const [worktreeId, ports] of getWorkspacePortsByWorktreeId(scan)) {
      groups.push({
        key: composeWorktreeHostIdentity(hostId, worktreeId),
        scanKey,
        runtimeTarget,
        worktreeId,
        displayName: ports[0].owner.displayName,
        ports
      })
    }
  }
  return groups.sort(
    (a, b) =>
      compareDisplayName(a.displayName, b.displayName) ||
      a.ports[0].port - b.ports[0].port ||
      a.key.localeCompare(b.key)
  )
}

export function getExternalWorkspacePorts(
  scansByKey: Record<string, WorkspacePortScanResult>
): (PortSource & { port: WorkspacePort })[] {
  return Object.entries(scansByKey)
    .flatMap(([scanKey, scan]) => {
      const runtimeTarget = workspacePortHostForScanKey(scanKey)
      if (runtimeTarget.kind === 'unknown') {
        return []
      }
      return scan.ports
        .filter((port) => port.kind !== 'workspace')
        .map((port) => ({ key: `${scanKey}:${port.id}`, scanKey, port, runtimeTarget }))
    })
    .sort((a, b) => comparePorts(a.port, b.port))
}
