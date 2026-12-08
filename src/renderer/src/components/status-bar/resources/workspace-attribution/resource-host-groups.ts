import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { uiCollator } from '@/i18n/ui-intl-formatters'
import type { UnifiedProjectGroup, UnifiedWorktreeRow } from './resource-usage-merge-types'
import type { ResourceHostKey } from '../fleet/resource-fleet-picks'

/** Why a host shows no workspaces: it can't be reached, runs an Orca too old to report them, or is still being read (a note). */
export type ResourceHostNotice = {
  status: 'unreachable' | 'update-required' | 'note'
  reason: string
}

export type ResourceHostGroup = {
  /** A fleet worker's group carries its picker key; every other group its execution host. */
  hostId: ResourceHostKey
  label: string
  repos: UnifiedProjectGroup[]
  notice?: ResourceHostNotice
}

const HOST_LABEL_COLLATION: Intl.CollatorOptions = { sensitivity: 'base' }

function withRows(repo: UnifiedProjectGroup, rows: UnifiedWorktreeRow[]): UnifiedProjectGroup {
  let cpu: number | null = null
  let memory: number | null = null
  for (const row of rows) {
    // Only sampled rows count, as in the merge's project totals.
    if (row.cpu !== null && row.memory !== null) {
      cpu = (cpu ?? 0) + row.cpu
      memory = (memory ?? 0) + row.memory
    }
  }
  return {
    ...repo,
    cpu,
    memory,
    hasRemoteChildren: rows.some((row) => row.isRemote),
    worktrees: rows
  }
}

/**
 * Projects by the host their workspaces run on: this computer first, then other hosts by name.
 * A project with workspaces on several hosts appears under each; one on a single host keeps its object.
 */
export function groupResourceReposByHost(
  repos: readonly UnifiedProjectGroup[],
  hostOfRow: (row: UnifiedWorktreeRow) => ExecutionHostId,
  hostLabel: (hostId: ExecutionHostId) => string,
  notices: ReadonlyMap<ExecutionHostId, ResourceHostNotice> = new Map()
): ResourceHostGroup[] {
  const reposByHost = new Map<ExecutionHostId, UnifiedProjectGroup[]>([
    [LOCAL_EXECUTION_HOST_ID, []]
  ])
  const add = (hostId: ExecutionHostId, repo: UnifiedProjectGroup): void => {
    const list = reposByHost.get(hostId)
    if (list) {
      list.push(repo)
    } else {
      reposByHost.set(hostId, [repo])
    }
  }
  for (const repo of repos) {
    const rowsByHost = new Map<ExecutionHostId, UnifiedWorktreeRow[]>()
    for (const row of repo.worktrees) {
      const hostId = hostOfRow(row)
      const rows = rowsByHost.get(hostId)
      if (rows) {
        rows.push(row)
      } else {
        rowsByHost.set(hostId, [row])
      }
    }
    if (rowsByHost.size === 1) {
      add([...rowsByHost.keys()][0], repo)
      continue
    }
    for (const [hostId, rows] of rowsByHost) {
      add(hostId, withRows(repo, rows))
    }
  }
  for (const hostId of notices.keys()) {
    if (!reposByHost.has(hostId)) {
      reposByHost.set(hostId, [])
    }
  }
  const groups = [...reposByHost].map(([hostId, hostRepos]): ResourceHostGroup => ({
    hostId,
    label: hostLabel(hostId),
    repos: hostRepos,
    ...(notices.has(hostId) ? { notice: notices.get(hostId) } : {})
  }))
  const [local, ...others] = groups
  const collator = uiCollator(HOST_LABEL_COLLATION)
  others.sort(
    (a, b) =>
      collator.compare(a.label, b.label) || (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : 0)
  )
  return [local, ...others]
}
