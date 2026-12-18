import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import { wslMoveJournalDirectory } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'

const WSL_MOVE_SLEPT_SPOOL_DIR_NAME = 'wsl-move-slept-scrollback'
// Matches WSL_MOVE_STARTUP_REWRITE_WAIT_MS so probing + recovery share one bounded startup wait.
const WSL_MOVE_STARTUP_WAIT_MS = 5_000

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function hasDirectoryEntriesOrError(dirPath: string): Promise<boolean> {
  try {
    return (await readdir(dirPath)).length > 0
  } catch (error) {
    // Missing folder means no persisted move work; keep unreadable errors fail-closed.
    return !isEnoentError(error)
  }
}

/** Resolves true as soon as any probe returns true; false only once every probe returns false. */
function anyProbePositive(probes: readonly Promise<boolean>[]): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let remaining = probes.length
    if (remaining === 0) {
      resolve(false)
      return
    }
    let settled = false
    for (const probe of probes) {
      void probe.then(
        (positive) => {
          if (settled) {
            return
          }
          if (positive) {
            settled = true
            resolve(true)
            return
          }
          remaining -= 1
          if (remaining === 0) {
            settled = true
            resolve(false)
          }
        },
        () => {
          if (!settled) {
            settled = true
            resolve(true)
          }
        }
      )
    }
  })
}

/** True when any persisted WSL move journal files exist (or the folder cannot be probed). */
export function hasWslMoveJournalFiles(userDataPath: string): Promise<boolean> {
  return hasDirectoryEntriesOrError(wslMoveJournalDirectory(userDataPath))
}

/** True when WSL move startup has retained rows, journals, or slept spools to process. */
export async function hasWslMoveStartupWork(userDataPath: string, store: Store): Promise<boolean> {
  if (
    store.getRepos().some((repo) => Boolean(repo.orcadRetained)) ||
    store.getFolderWorkspaces().some((workspace) => Boolean(workspace.orcadRetained))
  ) {
    return true
  }
  return anyProbePositive([
    hasWslMoveJournalFiles(userDataPath),
    hasDirectoryEntriesOrError(join(userDataPath, WSL_MOVE_SLEPT_SPOOL_DIR_NAME))
  ])
}

/** Starts WSL move startup inside one bounded startup wait; skips loading when proven empty. */
export async function startWslMoveStartupIfNeeded(
  userDataPath: string,
  store: Store
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      resolve('timeout')
    }, WSL_MOVE_STARTUP_WAIT_MS)
    timer.unref?.()
  })
  const runRecovery = (): Promise<void> =>
    import('../persistence/moving-wsl-projects/startup/wsl-move-main-startup')
      .then(({ startWslMoveStartupInMain }) => startWslMoveStartupInMain(userDataPath, store))
      .catch((error: unknown) => {
        console.warn('[wsl-move] Startup recovery failed:', error)
      })
  try {
    const probeOutcome = await Promise.race([hasWslMoveStartupWork(userDataPath, store), deadline])
    if (probeOutcome === false) {
      return
    }
    const recovery = runRecovery()
    if (timedOut || probeOutcome === 'timeout') {
      // Probe outlasted the startup budget: enter fenced recovery behind the window without hanging boot.
      void recovery
      return
    }
    await Promise.race([recovery, deadline])
  } finally {
    clearTimeout(timer)
  }
}
