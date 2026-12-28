import { runWslProcess } from '../execution/wsl-runner'
import { isSafeFishHistorySession } from '../../pty/history/fish-history-session'
import { isWslDistroRunning } from '../discovery/wsl-background-distro-gate'

/** Stopped distros must wait for a later cleanup; GC cannot boot them. */
export type WslFishHistoryCleanupOutcome = 'deleted' | 'skipped' | 'distro-stopped'

/** Join identical cleanups; the tombstone scheduler bounds concurrency across different sessions. */
const cleanupsInFlight = new Map<string, Promise<WslFishHistoryCleanupOutcome>>()

/** The deletion this cleanup belongs to: a workspace recreated at the same path has the same session. */
export type WslFishHistoryDeletion = { deletedAtMs: number; recreated: () => Promise<boolean> }

/** Resolve data home inside the distro, rejecting relative XDG_DATA_HOME as fish does. */
function fishCleanupScript(session: string, deletedAtMs: number): string {
  return [
    'set -l data_home $XDG_DATA_HOME',
    'string match -qr "^/" -- $data_home; or set data_home "$HOME/.local/share"',
    `set -l file "$data_home/fish/${session}_history"`,
    'set -l written (command stat -L -c %Y -- "$file" 2>/dev/null)',
    // A newer file is a new workspace's; an unreadable time keeps it too.
    `if string match -qr '^[0-9]+$' -- $written; and test $written -le ${Math.floor(deletedAtMs / 1000)}`,
    'command rm -f -- "$file"',
    'end'
  ].join('; ')
}

export function deleteWslFishHistoryFile(
  distro: string,
  session: string,
  deletion: WslFishHistoryDeletion,
  run: typeof runWslProcess = runWslProcess,
  isRunning: (distro: string) => Promise<boolean> = isWslDistroRunning
): Promise<WslFishHistoryCleanupOutcome> {
  if (
    !distro.trim() ||
    !isSafeFishHistorySession(session) ||
    !Number.isFinite(deletion.deletedAtMs)
  ) {
    return Promise.resolve('skipped')
  }
  const key = `${distro}\0${session}\0${deletion.deletedAtMs}`
  const existing = cleanupsInFlight.get(key)
  if (existing) {
    return existing
  }
  const cleanup = runCleanup(distro, session, deletion, run, isRunning).finally(() => {
    cleanupsInFlight.delete(key)
  })
  cleanupsInFlight.set(key, cleanup)
  return cleanup
}

async function runCleanup(
  distro: string,
  session: string,
  deletion: WslFishHistoryDeletion,
  run: typeof runWslProcess,
  isRunning: (distro: string) => Promise<boolean>
): Promise<WslFishHistoryCleanupOutcome> {
  if (await deletion.recreated()) {
    return 'skipped'
  }
  if (!(await isRunning(distro))) {
    return 'distro-stopped'
  }
  const result = await run({
    distro,
    // Prefer login PATH for fish installed by linuxbrew/nix, but permit the default PATH if probing fails.
    loginPath: 'preferred',
    program: 'fish',
    args: ['--command', fishCleanupScript(session, deletion.deletedAtMs)],
    timeoutMs: 5_000,
    // Asked last, so a terminal opened during the probe still counts.
    canStart: async () =>
      (await isWslDistroRunning(distro, { startedAfter: performance.now() })) &&
      !(await deletion.recreated())
  })
  if (result.code === null && (await deletion.recreated())) {
    return 'skipped'
  }
  // Every WSL terminal gets a record, so most distros have no fish; only the login PATH can prove that.
  if (result.code === 127 && result.environmentResolved && !result.timedOut) {
    return 'skipped'
  }
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `wsl fish history cleanup failed for ${distro}: code=${result.code} timedOut=${result.timedOut}`
    )
  }
  return 'deleted'
}
