import { existsSync, readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { hashWorktreeId } from './terminal-history-id'

const HISTORY_DIR_NAME = 'terminal-history'
const HISTORY_DIR_NAME_WSL = 'terminal-history-wsl'
// Tombstones survive a quit mid-removal so startup GC can finish them.
export const PENDING_DELETE_DIR_NAME = '.pending-delete'
const floatingHistoryHash = hashWorktreeId(FLOATING_TERMINAL_WORKTREE_ID)

export function isFloatingHistoryName(name: string): boolean {
  return name === floatingHistoryHash || name.startsWith(`${floatingHistoryHash}.`)
}

export function getPendingDeleteRoot(historyRoot: string): string {
  return join(historyRoot, PENDING_DELETE_DIR_NAME)
}

export function historyRootForTombstone(dir: string): string {
  return dirname(dirname(dir))
}

export function wslDistroForHistoryRoot(historyRoot: string): string | undefined {
  return basename(dirname(historyRoot)) === HISTORY_DIR_NAME_WSL ? basename(historyRoot) : undefined
}

export function getHistoryRoot(): string {
  return join(getAppEnvironment().getPath('userData'), HISTORY_DIR_NAME)
}

export function getHistoryRootWsl(distro: string): string {
  return join(getAppEnvironment().getPath('userData'), HISTORY_DIR_NAME_WSL, distro)
}

export function listWslHistoryRoots(): string[] {
  const wslRoot = join(getAppEnvironment().getPath('userData'), HISTORY_DIR_NAME_WSL)
  if (!existsSync(wslRoot)) {
    return []
  }
  try {
    return readdirSync(wslRoot).map((distro) => join(wslRoot, distro))
  } catch {
    return []
  }
}

export async function listWslHistoryRootsAsync(): Promise<string[]> {
  const wslRoot = join(getAppEnvironment().getPath('userData'), HISTORY_DIR_NAME_WSL)
  try {
    return (await readdir(wslRoot)).map((distro) => join(wslRoot, distro))
  } catch {
    return []
  }
}
