import {
  isAgentForegroundWrapperProcess,
  isExpectedAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { getFirstCommandToken } from '#shared/shell/command-resolution/command-token-scanner'
import { resolveOuterWrapperForegroundProcess } from '#shared/agent-status/process/foreground-wrapper-agent'
import { selectForegroundProcessCandidate } from '#shared/agent-status/process/foreground-process-selection'
import type { RemoteForegroundEvidence } from '#shared/terminal/pty/foreground/foreground-process-evidence'
import {
  lookupProcessByPid,
  lookupProcessChildren,
  type ProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { resolveRemoteForegroundEvidenceFromRows } from './remote-evidence'

export type BatchedForegroundProcessRequest = {
  rootPid: number
  fallbackProcess?: string | null
}

export type BatchedForegroundProcessResult = {
  available: boolean
  processName: string | null
  reason?: string
  /** True only for a readable table with no other tty groups/stopped processes and the shell alone in its group.
   * Keep the wire name for old clients; stricter proof can only reduce skipped sweeps. */
  shellOwnsEveryTtyProcessGroup?: boolean
}

export type RemoteForegroundEvidenceOptions = {
  ptyId: string
  ptyIncarnationId: string
  authorityGeneration: string
  observationEpoch: number
  capturedAgeMs: number
  platform?: NodeJS.Platform
  /** Opt-in: receives bounded live foreground argv strings from the same capture. */
  onCommandLines?: (lines: readonly string[] | undefined) => void
}

/** Resolve a host-stamped, fenced observation from one complete process-table capture. */
export function resolveRemoteForegroundEvidence(
  request: BatchedForegroundProcessRequest,
  options: RemoteForegroundEvidenceOptions,
  rows: readonly ProcessTableRow[]
): RemoteForegroundEvidence {
  return resolveRemoteForegroundEvidenceFromRows(
    request,
    options,
    rows,
    resolveAgentForegroundProcessesFromIndex
  )
}

type PaneOccupancy = {
  processGroupsByTty: ReadonlyMap<number, ReadonlySet<number>>
  stoppedTtys: ReadonlySet<number>
  /** Count all group members: killpg also reaches members without a controlling terminal. */
  rowsByProcessGroup: ReadonlyMap<number, number>
  /** Missing pgid rows make group counts insufficient to prove idle. */
  processGroupsIncomplete: boolean
}

const paneOccupancyByCapture = new WeakMap<readonly ProcessTableRow[], PaneOccupancy>()

/** A live tpgid identifies one controlling terminal; memoize its groups and host-wide group sizes per shared capture. */
export function getPaneOccupancy(rows: readonly ProcessTableRow[]): PaneOccupancy {
  const cached = paneOccupancyByCapture.get(rows)
  if (cached) {
    return cached
  }
  const processGroupsByTty = new Map<number, Set<number>>()
  const stoppedTtys = new Set<number>()
  const rowsByProcessGroup = new Map<number, number>()
  let processGroupsIncomplete = false
  for (const row of rows) {
    const pgid = row.pgid
    if (pgid === undefined) {
      processGroupsIncomplete = true
      continue
    }
    rowsByProcessGroup.set(pgid, (rowsByProcessGroup.get(pgid) ?? 0) + 1)
    const tpgid = row.tpgid
    if (tpgid === undefined || tpgid <= 0) {
      continue
    }
    let groups = processGroupsByTty.get(tpgid)
    if (groups === undefined) {
      groups = new Set<number>()
      processGroupsByTty.set(tpgid, groups)
    }
    groups.add(pgid)
    // `T` is a job-control stop (Ctrl-Z), `t` a tracing stop. Both are work the pane still holds.
    const statCode = row.stat.charCodeAt(0)
    if (statCode === 0x54 || statCode === 0x74) {
      stoppedTtys.add(tpgid)
    }
  }
  const occupancy: PaneOccupancy = {
    processGroupsByTty,
    stoppedTtys,
    rowsByProcessGroup,
    processGroupsIncomplete
  }
  paneOccupancyByCapture.set(rows, occupancy)
  return occupancy
}

type OwnedProcessRow = ProcessTableRow & { depth: number }

function resolveSingleForegroundRequest(
  index: ProcessTableIndex,
  occupancy: PaneOccupancy,
  rowsByOwner: ReadonlyMap<number, OwnedProcessRow[]>,
  request: BatchedForegroundProcessRequest
): BatchedForegroundProcessResult {
  const root = lookupProcessByPid(index, request.rootPid)
  if (!root) {
    return {
      available: false,
      processName: request.fallbackProcess ?? null,
      reason: 'root_missing'
    }
  }
  const rootPgid = root.pgid
  const rootTpgid = root.tpgid
  if (rootPgid === undefined || rootTpgid === undefined) {
    return {
      available: false,
      processName: request.fallbackProcess ?? null,
      reason: 'correlation_unavailable'
    }
  }
  if (rootTpgid === 0 || rootTpgid === -1) {
    return {
      available: false,
      processName: request.fallbackProcess ?? null,
      reason: 'no_controlling_tty'
    }
  }
  // Sweep authorization needs both: no other tty group (background/stopped jobs), and no other shell-group member
  // anywhere (job control off, detached/reparented children). Missing evidence never proves idle.
  // Capture age bounds races with new work; ps permission/namespace omissions remain unobservable despite killpg reach.
  const ttyProcessGroups = occupancy.processGroupsByTty.get(rootTpgid)
  const shellOwnsEveryTtyProcessGroup =
    rootTpgid === rootPgid &&
    ttyProcessGroups !== undefined &&
    ttyProcessGroups.size === 1 &&
    ttyProcessGroups.has(rootPgid) &&
    !occupancy.stoppedTtys.has(rootTpgid) &&
    !occupancy.processGroupsIncomplete &&
    // The root counts itself; exactly one group member excludes all other killpg targets.
    occupancy.rowsByProcessGroup.get(rootPgid) === 1
  const allCandidates = rowsByOwner.get(root.pid)
  if (allCandidates === undefined || allCandidates.length === 0) {
    return { available: true, processName: null, shellOwnsEveryTtyProcessGroup }
  }
  const fallbackProcess = request.fallbackProcess
  const wrapperFallback =
    typeof fallbackProcess === 'string' && isAgentForegroundWrapperProcess(fallbackProcess)
  const candidates: OwnedProcessRow[] = []
  for (const row of allCandidates) {
    if (row.pgid !== rootTpgid) {
      continue
    }
    // A foreground process whose argv ps withheld could be the agent: absence of a name proves nothing.
    if (unreadableArgvName(row.command) !== null) {
      return {
        available: false,
        processName: fallbackProcess ?? null,
        reason: 'argv_unreadable'
      }
    }
    if (
      !wrapperFallback ||
      isExpectedAgentProcess(getFirstCommandToken(row.command), fallbackProcess)
    ) {
      candidates.push(row)
    }
  }
  if (candidates.length === 0 || (wrapperFallback && candidates.length !== 1)) {
    return { available: true, processName: null, shellOwnsEveryTtyProcessGroup }
  }
  const selected = selectForegroundProcessCandidate(candidates, allCandidates)
  if (selected) {
    return {
      available: true,
      processName: resolveOuterWrapperForegroundProcess(
        selected.recognized,
        selected.candidate,
        allCandidates
      ),
      shellOwnsEveryTtyProcessGroup
    }
  }
  return { available: true, processName: null, shellOwnsEveryTtyProcessGroup }
}

export function resolveAgentForegroundProcessesFromIndex(
  index: ProcessTableIndex,
  requests: readonly BatchedForegroundProcessRequest[]
): BatchedForegroundProcessResult[] {
  const uniqueRoots = new Set<number>()
  for (const request of requests) {
    uniqueRoots.add(request.rootPid)
  }
  const depthByPid = new Map<number, number>()
  const rowsByOwner = new Map<number, OwnedProcessRow[]>()
  const queue: { row: ProcessTableRow; owner: number; depth: number }[] = []
  for (const rootPid of uniqueRoots) {
    const root = lookupProcessByPid(index, rootPid)
    if (root) {
      depthByPid.set(root.pid, 0)
      queue.push({ row: root, owner: root.pid, depth: 0 })
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor]
    const row = current.row
    if (current.depth > 0) {
      let owned = rowsByOwner.get(current.owner)
      if (owned === undefined) {
        owned = []
        rowsByOwner.set(current.owner, owned)
      }
      owned.push({
        pid: row.pid,
        ppid: row.ppid,
        pgid: row.pgid,
        tpgid: row.tpgid,
        tty: row.tty,
        startTime: row.startTime,
        stat: row.stat,
        command: row.command,
        depth: current.depth
      } satisfies Record<keyof OwnedProcessRow, unknown> & OwnedProcessRow)
    }
    const children = lookupProcessChildren(index, row.pid)
    if (children === undefined) {
      continue
    }
    for (const child of children) {
      const isRoot = uniqueRoots.has(child.pid)
      const childOwner = isRoot ? child.pid : current.owner
      const childDepth = isRoot ? 0 : current.depth + 1
      const priorDepth = depthByPid.get(child.pid)
      if (priorDepth !== undefined && priorDepth <= childDepth) {
        continue
      }
      depthByPid.set(child.pid, childDepth)
      queue.push({ row: child, owner: childOwner, depth: childDepth })
    }
  }

  const occupancy = getPaneOccupancy(index.rows)
  const results: BatchedForegroundProcessResult[] = []
  for (const request of requests) {
    results.push(resolveSingleForegroundRequest(index, occupancy, rowsByOwner, request))
  }
  return results
}
