import { readlink } from 'node:fs/promises'
import os from 'node:os'
import type { ProgramMemory } from '../../shared/diagnostics/process-stats-types'
import { readLibprocProcessFilePath } from '../../shared/process-observation/darwin/libproc-addon'
import type { ProcRow } from './process-index'

const MAX_PROGRAMS = 3
// Self-updating CLIs such as Claude Code run `<tool>/versions/2.1.353`, so the kernel names the process by its version.
const VERSION_NAME = /^v?\d+(?:\.\d+)+(?:[-+][\w.]+)?$/
// Per version string, not per process: one path read names every session running that build.
const versionedNames = new Map<string, string | null>()

/** `claude` for `…/claude/versions/2.1.353`; null for any other layout. */
export function toolNameFromVersionedPath(executablePath: string): string | null {
  const parts = executablePath.split(/[\\/]/)
  const index = parts.length - 2
  return parts[index] === 'versions' && index > 0 && parts[index - 1] ? parts[index - 1] : null
}

// A wedged /proc read must not hold up the resource poll, as in readExecutableNames.
const PROC_READ_TIMEOUT_MS = 1_000

function readProcExecutable(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), PROC_READ_TIMEOUT_MS)
    timer.unref?.()
    const settle = (target: string | undefined): void => {
      clearTimeout(timer)
      resolve(target)
    }
    readlink(`/proc/${pid}/exe`).then(settle, () => settle(undefined))
  })
}

async function readExecutablePath(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null | undefined> {
  if (platform === 'darwin') {
    return readLibprocProcessFilePath('executable', pid)
  }
  if (platform === 'linux') {
    return readProcExecutable(pid)
  }
  return null
}

/** Renames version-named processes after their tool; an unreadable path keeps the version for this sweep. */
export async function nameVersionedExecutables(
  rows: readonly ProcRow[],
  platform: NodeJS.Platform = os.platform()
): Promise<void> {
  const unresolved = new Map<string, number>()
  for (const row of rows) {
    if (row.name && VERSION_NAME.test(row.name) && !versionedNames.has(row.name)) {
      unresolved.set(row.name, row.pid)
    }
  }
  // Sequential: the macOS reader allows two lookups at once, and there is about one build per agent CLI.
  for (const [name, pid] of unresolved) {
    const executablePath = await readExecutablePath(pid, platform)
    if (executablePath !== undefined) {
      versionedNames.set(name, executablePath && toolNameFromVersionedPath(executablePath))
    }
  }
  for (const row of rows) {
    const toolName = row.name ? versionedNames.get(row.name) : undefined
    if (toolName) {
      row.name = toolName
    }
  }
}

/** Each session tree's processes grouped by executable name, largest first; unnamed processes are skipped. */
export function summarizeProgramMemory(
  sessions: readonly (readonly ProcRow[])[],
  limit = MAX_PROGRAMS
): ProgramMemory[] {
  const byName = new Map<string, ProgramMemory>()
  for (const rows of sessions) {
    const counted = new Set<string>()
    for (const { name, memory } of rows) {
      if (!name) {
        continue
      }
      let program = byName.get(name)
      if (!program) {
        program = { name, processes: 0, sessions: 0, memory: 0 }
        byName.set(name, program)
      }
      program.processes += 1
      program.memory += memory
      if (!counted.has(name)) {
        counted.add(name)
        program.sessions += 1
      }
    }
  }
  return [...byName.values()].sort((a, b) => b.memory - a.memory).slice(0, limit)
}
