import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'

const MB = 1024 * 1024

// Half of a 16 GB machine.
export const DEFAULT_TERMINAL_RAM_WARNING_MB = 8192
export const TERMINAL_RAM_WARNING_CHOICES_MB = [0, 4096, 6144, 8192, 12288, 16384, 24576]
export const HIGH_MEMORY_SHELL_BYTES = 1024 * MB

export function resolveTerminalRamWarningMb(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_TERMINAL_RAM_WARNING_MB
}

export function getTerminalDaemonMemory(snapshot: MemorySnapshot): number {
  return snapshot.worktrees.reduce(
    (sum, worktree) => worktree.sessions.reduce((inner, session) => inner + session.memory, sum),
    snapshot.daemonMemory ?? 0
  )
}

export function isOverTerminalRamWarning(bytes: number, warningMb: number): boolean {
  return warningMb > 0 && bytes > warningMb * MB
}
