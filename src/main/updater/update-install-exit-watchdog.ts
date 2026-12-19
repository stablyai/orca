import { spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'
import { recordAgentSessionRuntimeEnd } from '../runtime/agent-session/records/agent-session-runtime-end-record'
import {
  clearRuntimeRestartMarker,
  writeRuntimeRestartMarkerSync
} from '../runtime/rpc/server/runtime-restart-marker-file'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { getRuntimeRestartMarkerPath } from '../../shared/remote-runtime/bootstrap/runtime-restart-marker'

// Leave time for slow-disk checkpoints and final saves without stranding ShipIt/AppImage forever.
// Why: the AppImage relaunch helper (config/patches/electron-updater@6.8.12.patch) waits at most ~30 s for this process to exit, so stay well under that.
export const UPDATE_INSTALL_EXIT_TIMEOUT_MS = 20_000
// Windows' installer terminates install-folder processes after ORCA_UPDATE_EXIT_GRACE_MS (22 s,
// config/nsis/orca-process-check.nsh); exit on our own first rather than be killed mid-write.
export const WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS = 8_000

export function updateInstallExitTimeoutMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32'
    ? WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS
    : UPDATE_INSTALL_EXIT_TIMEOUT_MS
}

// The JS timer above cannot fire once app.quit() stops the message loop or native shutdown wedges,
// so a detached helper enforces the same deadline from outside the process (see spawnHardExitWatchdog).
// The buffer lets the graceful JS path win whenever the loop is alive; the helper is only a backstop.
export const HARD_EXIT_WATCHDOG_BUFFER_MS = 2_000

export function hardExitWatchdogDelayMs(timeoutMs: number): number {
  return timeoutMs + HARD_EXIT_WATCHDOG_BUFFER_MS
}

export const HARD_EXIT_WATCHDOG_RECORD_FILE = 'update-install-exit-watchdog.json'

// Runs under ELECTRON_RUN_AS_NODE in a detached copy of this binary. Env-only inputs, no interpolation.
// Polls the parent and exits as soon as it is gone (a clean exit must not leave this helper holding the
// install folder), records itself to its own file (diagnostics may already be down), then kills a
// still-alive parent at the deadline. A marker naming a different pid means a newer restart owns the
// shutdown; a missing marker (cleared by a metadata publish, or never published) does not cancel.
export const HARD_EXIT_WATCHDOG_SCRIPT = [
  '(async () => {',
  "  const fs = await import('node:fs');",
  '  const pid = Number(process.env.ORCA_UPDATE_EXIT_WATCHDOG_PID);',
  '  const delayMs = Number(process.env.ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS);',
  '  const recordPath = process.env.ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH;',
  '  const markerPath = process.env.ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH;',
  '  const parentAlive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };',
  '  const poll = setInterval(() => { if (!parentAlive()) process.exit(0); }, 250);',
  '  poll.unref?.();',
  '  setTimeout(() => {',
  '    clearInterval(poll);',
  '    if (!parentAlive()) return;',
  '    try {',
  "      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));",
  '      if (marker.pid !== pid) return;',
  '    } catch {}',
  "    try { fs.writeFileSync(recordPath, JSON.stringify({ event: 'install_exit_hard_watchdog_fired', pid, delayMs, at: Date.now() }) + '\\n'); } catch {}",
  "    try { process.kill(pid, 'SIGKILL'); } catch {}",
  '  }, delayMs);',
  '})();'
].join('\n')

let exitTimer: ReturnType<typeof setTimeout> | null = null
let hardExitChild: ChildProcess | null = null

function hardExitRecordPath(userDataPath: string): string {
  return join(userDataPath, HARD_EXIT_WATCHDOG_RECORD_FILE)
}

// Diagnostics may already be torn down when this fires, so the record goes to its own file synchronously.
function recordWatchdogFiredSync(recordPath: string, event: string, timeoutMs: number): void {
  try {
    writeFileSync(
      recordPath,
      `${JSON.stringify({ event, pid: process.pid, timeoutMs, at: Date.now() })}\n`
    )
  } catch {}
}

function spawnHardExitWatchdog(userDataPath: string, timeoutMs: number): ChildProcess | null {
  try {
    const child = spawn(process.execPath, ['-e', HARD_EXIT_WATCHDOG_SCRIPT], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        ORCA_UPDATE_EXIT_WATCHDOG_PID: String(process.pid),
        ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS: String(hardExitWatchdogDelayMs(timeoutMs)),
        ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH: getRuntimeRestartMarkerPath(userDataPath),
        ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH: hardExitRecordPath(userDataPath)
      }
    })
    child.on('error', () => {})
    child.unref()
    return child
  } catch {
    return null
  }
}

export function armUpdateInstallExitWatchdog(timeoutMs = updateInstallExitTimeoutMs()): void {
  if (exitTimer) {
    return
  }
  // The install is committed, so CLI callers in surviving terminals should wait, not reopen Orca.
  const userDataPath = restartMarkerUserDataPath()
  if (userDataPath) {
    // Publish synchronously before arming anything else: an async write could still be in flight
    // when JS stops during quit, leaving CLI waiters and the helper without a marker.
    writeRuntimeRestartMarkerSync(userDataPath, 'update')
    hardExitChild = spawnHardExitWatchdog(userDataPath, timeoutMs)
  }
  exitTimer = setTimeout(() => {
    recordUpdaterLifecycle(
      'install_exit_watchdog_fired',
      { timeoutMs },
      {
        level: 'warn',
        message: `Shutdown did not finish within ${timeoutMs}ms of committing the update install; forcing exit so the installer can relaunch`,
        flushMode: 'sync'
      }
    )
    if (userDataPath) {
      recordWatchdogFiredSync(
        hardExitRecordPath(userDataPath),
        'install_exit_watchdog_fired',
        timeoutMs
      )
    }
    // Exit successfully so ShipIt/launchd can follow the normal relaunch path.
    recordAgentSessionRuntimeEnd('update')
    app.exit(0)
  }, timeoutMs)
  exitTimer.unref?.()
}

// Recovery resumes the app; an armed watchdog would kill the restored session.
export function disarmUpdateInstallExitWatchdog(): void {
  if (exitTimer) {
    clearTimeout(exitTimer)
    exitTimer = null
    hardExitChild?.kill()
    hardExitChild = null
    const userDataPath = restartMarkerUserDataPath()
    if (userDataPath) {
      void clearRuntimeRestartMarker(userDataPath)
    }
  }
}

// No app environment means no profile for a CLI to read.
function restartMarkerUserDataPath(): string | null {
  try {
    return getCanonicalUserDataPath()
  } catch {
    return null
  }
}
