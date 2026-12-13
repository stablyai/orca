import {
  readPtyForegroundGroupLive,
  resolvePtyForegroundMembers
} from '../../pty/process-retirement/pty-master-foreground-observation'
import { readPtsName } from '../../pty/process-retirement/node-pty-pts-name'
import {
  getSnapshotRowsOnTty,
  normalizePtyTty
} from '../../pty/process-retirement/terminal-process-rows'
import type { IPty } from 'node-pty'
import {
  isMsysExecShellProcess,
  isShellProcess
} from '../../../shared/agent-status/process/shell-process-detection'
import {
  getCommandTokenPathBasename,
  getFirstCommandToken
} from '../../../shared/shell/command-resolution/command-token-scanner'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '../../../shared/process-observation/tables/process-table-index'
import { hasControllingTty } from '../../../shared/terminal/pty/native-process/posix-controlling-terminal'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '../../../shared/process-observation/tables/process-table-snapshot'
import {
  getFreshProcessTableSnapshot,
  getProcessTableSnapshot
} from '../../../shared/process-observation/tables/process-table-snapshot-reader'
import { selectForegroundProcessCandidate } from '../../../shared/agent-status/process/foreground-process-selection'
import { resolveOuterWrapperForegroundProcess } from '../../../shared/agent-status/process/foreground-wrapper-agent'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import {
  resolveAgentForegroundProcessWithAvailability,
  type AgentForegroundProcessResolution
} from '../../providers/foreground/agent-process'
import type { AgentForegroundResolutionOptions } from '../../providers/foreground/windows/agent-process'
import { readWindowsMsysPollOrphanOptions } from '../../providers/foreground/windows/msys-orphan-resolution'
import { readWindowsPtyJobProcessIdsAsync } from '../../providers/foreground/windows/pty-job-membership'
import { ptyShellProcessId } from '../../windows/windows-pty-job'
import {
  readWindowsProcessIdentityTable,
  readWindowsProcessIdentityTableFresh
} from '../../windows/windows-process-table'

export function ptyProcessNameIsSpawnFile(proc: IPty): boolean {
  return 'processNameIsSpawnFile' in proc && proc.processNameIsSpawnFile === true
}

export function createPtyForegroundResolver(
  proc: IPty
): typeof resolveAgentForegroundProcessWithAvailability {
  const resolveFromRoot = ptyProcessNameIsSpawnFile(proc)
    ? (_pid: number | null | undefined, fallback: string | null, options = {}) =>
        resolveSpawnFileForegroundProcess(proc, fallback, options)
    : resolveAgentForegroundProcessWithAvailability
  if (process.platform === 'win32') {
    return (pid, fallback, options = {}) => {
      if (
        options.jobProcessIds !== undefined ||
        options.readWindowsConsoleAttachedProcessIds !== undefined ||
        !fallback ||
        !isMsysExecShellProcess(fallback)
      ) {
        return resolveFromRoot(pid, fallback, options)
      }
      return readWindowsMsysPollOrphanOptions(proc, fallback).then((msysOptions) =>
        resolveFromRoot(pid, fallback, { ...options, ...msysOptions })
      )
    }
  }
  return async (pid, fallback, options = {}) => {
    // Undefined: the native image cannot report the group, so the root-pid reader decides as before.
    const group = await readPtyForegroundGroupLive(proc)
    return group === undefined
      ? resolveFromRoot(pid, fallback, options)
      : resolveMasterGroupForegroundProcess(proc, group, fallback, options)
  }
}

/** Display reads name the master's foreground group from the shared snapshot; only decisions take a fresh
 * terminal capture. */
export async function resolveMasterGroupForegroundProcess(
  proc: IPty,
  group: number | null,
  fallbackProcess: string | null,
  options: AgentForegroundResolutionOptions = {}
): Promise<AgentForegroundProcessResolution> {
  const tty = normalizePtyTty(readPtsName(proc) ?? '')
  if (group === null || !tty) {
    return { available: false, processName: fallbackProcess }
  }
  try {
    const rows = getSnapshotRowsOnTty(
      options.fresh ? await getFreshProcessTableSnapshot() : await getProcessTableSnapshot(),
      tty
    )
    const sample = resolvePtyForegroundMembers(rows, group)
    // A foreground member whose argv ps withheld could be the agent, so its absence is not proof.
    if (
      sample.verdict !== 'observed' ||
      rows.some((row) => row.pgid === group && unreadableArgvName(row.command) !== null)
    ) {
      return { available: false, processName: fallbackProcess }
    }
    return {
      available: true,
      // A spawn-file name is static, so the member names the program; otherwise node-pty's name stays the fallback.
      processName:
        ptyProcessNameIsSpawnFile(proc) || recognizeAgentProcess(sample.processName)
          ? sample.processName
          : fallbackProcess
    }
  } catch {
    return { available: false, processName: fallbackProcess }
  }
}

export function shouldCachePtyForeground(name: string | null, staticName: boolean): name is string {
  return (
    name !== null && (recognizeAgentProcess(name) !== null || (staticName && !isShellProcess(name)))
  )
}

export function resolveSpawnFileForegroundFromRows(
  rows: readonly ProcessTableRow[],
  rootPid: number
): AgentForegroundProcessResolution {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root || !root.tpgid || root.tpgid < 0 || !hasControllingTty(root.tty)) {
    return { available: false, processName: null }
  }
  const tree = [{ ...root, depth: 0 }, ...collectDescendantsFromIndex(index, rootPid)]
  const candidates = tree
    .filter((row) => row.pgid === root.tpgid && row.tty === root.tty && !/[TZ]/.test(row.stat))
    .sort((left, right) => right.depth - left.depth)
  const foreground = candidates[0]
  // A foreground process whose argv ps withheld could be the agent, so its absence is not proof.
  if (!foreground || candidates.some((row) => unreadableArgvName(row.command) !== null)) {
    return { available: false, processName: null }
  }
  const name = getCommandTokenPathBasename(getFirstCommandToken(foreground.command)).replace(
    /^-/,
    ''
  )
  const selected = selectForegroundProcessCandidate(candidates, tree)
  return {
    available: name.length > 0,
    processName: selected
      ? resolveOuterWrapperForegroundProcess(selected.recognized, selected.candidate, tree)
      : recognizeAgentProcess(name)
        ? null
        : name || null
  }
}

export async function resolveSpawnFileForegroundProcess(
  proc: IPty,
  fallbackProcess: string | null,
  options: AgentForegroundResolutionOptions = {}
): Promise<AgentForegroundProcessResolution> {
  try {
    if (process.platform !== 'win32') {
      const rows = options.fresh
        ? await getFreshProcessTableSnapshot()
        : await getProcessTableSnapshot()
      return resolveSpawnFileForegroundFromRows(rows, proc.pid)
    }
    const resolution = await resolveAgentForegroundProcessWithAvailability(
      proc.pid,
      fallbackProcess,
      options
    )
    if (!resolution.available || recognizeAgentProcess(resolution.processName)) {
      return resolution
    }
    const members =
      options.jobProcessIds !== undefined
        ? options.jobProcessIds
        : await readWindowsPtyJobProcessIdsAsync(proc)
    const shellPid = ptyShellProcessId(proc)
    if (!members || shellPid === undefined) {
      return { available: false, processName: null }
    }
    if (members.size === 1) {
      return { available: true, processName: fallbackProcess }
    }
    const rows = options.fresh
      ? await readWindowsProcessIdentityTableFresh()
      : await readWindowsProcessIdentityTable()
    const candidate = collectDescendantsFromIndex(getProcessTableIndex(rows), shellPid)
      .filter((row) => members.has(row.pid))
      .sort((left, right) => right.depth - left.depth)[0]
    // Only the agent resolver can grant an identity after ambiguity and console checks.
    if (candidate && recognizeAgentProcess(candidate.name)) {
      return resolution
    }
    return candidate
      ? {
          available: true,
          processName: candidate.name,
          processId: candidate.pid,
          ...(candidate.creationTimeMs !== undefined
            ? { processCreationTimeMs: candidate.creationTimeMs }
            : {})
        }
      : { available: false, processName: null }
  } catch {
    return { available: false, processName: null }
  }
}
