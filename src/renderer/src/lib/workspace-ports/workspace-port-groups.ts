import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { workspacePortHostForScanKey } from './workspace-port-host-availability'
import { compareDisplayName } from '../../../../shared/worktree/display-name-order'
import type {
  WorkspacePort,
  WorkspacePortScanResult
} from '../../../../shared/workspace/ports/workspace-ports'

export type WorkspacePortGroup = {
  worktreeId: string
  repoId: string
  displayName: string
  ports: WorkspacePort[]
}

const portsByWorktreeCache = new WeakMap<WorkspacePortScanResult, Map<string, WorkspacePort[]>>()
const workspaceGroupsCache = new WeakMap<WorkspacePortScanResult, WorkspacePortGroup[]>()
const EMPTY_PORTS_BY_WORKTREE = new Map<string, WorkspacePort[]>()
const EMPTY_WORKSPACE_PORT_GROUPS: WorkspacePortGroup[] = []

function comparePorts(a: WorkspacePort, b: WorkspacePort): number {
  return a.port - b.port || (a.processName ?? '').localeCompare(b.processName ?? '')
}

export function getWorkspacePortsByWorktreeId(
  scan: WorkspacePortScanResult | null | undefined
): Map<string, WorkspacePort[]> {
  if (!scan) {
    return EMPTY_PORTS_BY_WORKTREE
  }
  const cached = portsByWorktreeCache.get(scan)
  if (cached) {
    return cached
  }
  const grouped = new Map<string, WorkspacePort[]>()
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
  scan: WorkspacePortScanResult | null | undefined
): WorkspacePortGroup[] {
  if (!scan) {
    return EMPTY_WORKSPACE_PORT_GROUPS
  }
  const cached = workspaceGroupsCache.get(scan)
  if (cached) {
    return cached
  }
  const groupsByWorktreeId = new Map<string, WorkspacePortGroup>()
  for (const port of scan.ports) {
    if (port.kind !== 'workspace') {
      continue
    }
    const current = groupsByWorktreeId.get(port.owner.worktreeId)
    if (current) {
      current.ports.push(port)
    } else {
      groupsByWorktreeId.set(port.owner.worktreeId, {
        worktreeId: port.owner.worktreeId,
        repoId: port.owner.repoId,
        displayName: port.owner.displayName ?? '',
        ports: [port]
      })
    }
  }
  const groups = [...groupsByWorktreeId.values()]
    .map((group) => ({ ...group, ports: [...group.ports].sort(comparePorts) }))
    .sort(
      (a, b) =>
        compareDisplayName(a.displayName, b.displayName) ||
        (a.ports[0]?.port ?? 0) - (b.ports[0]?.port ?? 0)
    )
  workspaceGroupsCache.set(scan, groups)
  return groups
}

export function getExternalWorkspacePorts(
  scansByKey: Record<string, WorkspacePortScanResult>
): { key: string; port: WorkspacePort; runtimeTarget: RuntimeClientTarget }[] {
  return Object.entries(scansByKey)
    .flatMap(([scanKey, scan]) => {
      const runtimeTarget = workspacePortHostForScanKey(scanKey)
      if (runtimeTarget.kind === 'unknown') {
        return []
      }
      return scan.ports
        .filter((port) => port.kind !== 'workspace')
        .map((port) => ({ key: `${scanKey}:${port.id}`, port, runtimeTarget }))
    })
    .sort((a, b) => comparePorts(a.port, b.port))
}
