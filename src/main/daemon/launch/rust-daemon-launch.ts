import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import {
  getDaemonHostRootDir,
  isPackagedElectronWin32
} from '../executable-host/windows/daemon-host-relocation'
import { DaemonClient } from '../transport/client/daemon-client'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../../worker-threads/worker-thread-entry-path'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'

const RUST_DAEMON_STARTUP_TIMEOUT_MS = 5_000
const RUST_DAEMON_POLL_INTERVAL_MS = 40

export function rustDaemonCandidates(
  layout: WorkerEntryLayout = currentWorkerEntryLayout(__dirname)
): string[] {
  const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
  const execDir = dirname(process.execPath)
  // Electron's argv[1] is a user argument, not a script: only plain-Node hosts (orcad) get a script dir.
  const scriptDir = resolveEntryScriptDir()
  // Never resolve relative to process.cwd(): a cloned repo could plant native/orca-terminal-host/... and run at startup.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const devCandidates = checkoutRoot
    ? [
        join(checkoutRoot, 'native/orca-terminal-host/.build', process.arch, binName),
        join(checkoutRoot, 'native/orca-terminal-host/target/release', binName)
      ]
    : []
  return [
    ...(process.env.ORCA_TERMINAL_HOST_BIN ? [process.env.ORCA_TERMINAL_HOST_BIN] : []),
    ...(layout.resourcesPath ? [join(layout.resourcesPath, 'bin', binName)] : []),
    ...(scriptDir ? [join(scriptDir, 'bin', binName), join(scriptDir, binName)] : []),
    join(execDir, 'bin', binName),
    join(execDir, binName),
    ...devCandidates
  ]
}

/** Copies packaged Windows `orca-terminal-host.exe` outside `$INSTDIR` so NSIS updates do not kill live PTYs. */
async function relocatePackagedWindowsRustBinary(sourcePath: string): Promise<string | null> {
  try {
    const hash = createHash('sha256')
      .update(await readFile(sourcePath))
      .digest('hex')
      .slice(0, 16)
    // Stage in a sibling root outside getDaemonHostRootDir() so Node's pruneOldDaemonHosts walk never reclaims it.
    const stageDir = join(dirname(getDaemonHostRootDir()), 'rust-daemon-host', hash)
    const stagedPath = join(stageDir, 'orca-terminal-host.exe')
    try {
      await access(stagedPath, fsConstants.F_OK)
      return stagedPath
    } catch {
      // Not staged yet.
    }
    await mkdir(stageDir, { recursive: true })
    const tmpPath = join(stageDir, `.orca-terminal-host.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await copyFile(sourcePath, tmpPath)
      await renameWithWindowsRetry(tmpPath, stagedPath)
      return stagedPath
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {})
      try {
        await access(stagedPath, fsConstants.F_OK)
        return stagedPath
      } catch {
        throw error
      }
    }
  } catch (error) {
    console.warn(
      '[daemon] failed to relocate packaged Windows orca-terminal-host.exe, falling back to Node:',
      error
    )
    return null
  }
}

export async function resolveRustDaemonBinary(): Promise<string | null> {
  // Opt-in on every platform (ORCA_USE_RUST_DAEMON=1): macOS/Linux default stays Node until the
  // Rust host gains providerRelay/toolRelayFront/providerSpawn capability parity (STA-20829) and
  // launchd/AppImage/systemd-scope launch parity (STA-20832); Windows additionally waits on
  // inbox-ConPTY first-keystroke & orcad adoption parity.
  const enabled = process.env.ORCA_USE_RUST_DAEMON === '1'
  if (!enabled) {
    if (process.platform !== 'win32') {
      trackRustNativeDaemonLaunch({
        daemon: 'terminal_host',
        outcome: 'fallback_node',
        reason: 'disabled_env'
      })
    }
    return null
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of rustDaemonCandidates()) {
    try {
      await access(candidate, mode)
      if (process.platform === 'win32' && isPackagedElectronWin32()) {
        const relocated = await relocatePackagedWindowsRustBinary(candidate)
        if (!relocated) {
          trackRustNativeDaemonLaunch({
            daemon: 'terminal_host',
            outcome: 'fallback_node',
            reason: 'windows_relocation_failed'
          })
        }
        return relocated
      }
      return candidate
    } catch {
      // Try next candidate path.
    }
  }
  trackRustNativeDaemonLaunch({
    daemon: 'terminal_host',
    outcome: 'fallback_node',
    reason: 'binary_missing'
  })
  return null
}

async function waitForRustDaemonReady(
  socketPath: string,
  tokenPath: string,
  expectedLaunchNonce: string | null,
  deadlineMs: number,
  hasExited: () => boolean
): Promise<DaemonClient | null> {
  while (Date.now() < deadlineMs && !hasExited()) {
    const remaining = Math.max(100, deadlineMs - Date.now())
    const client = new DaemonClient({ socketPath, tokenPath })
    try {
      await client.ensureConnectedWithin(Math.min(remaining, 500))
      const identity = client.getDaemonIdentity()
      if (expectedLaunchNonce === null || identity?.launchNonce === expectedLaunchNonce) {
        return client
      }
      client.disconnect()
      return null
    } catch {
      client.disconnect()
      await new Promise((r) => setTimeout(r, RUST_DAEMON_POLL_INTERVAL_MS))
    }
  }
  return null
}

export type RustDaemonLaunchParams = {
  entryPath: string
  userDataPath: string
  socketPath: string
  tokenPath: string
  pidPath: string
  launchNonce: string
  macosLoginSessionWatch: boolean
  spawnAdmission?: 'observe' | 'enforce'
}

export type RustDaemonLaunchResult = {
  child: ChildProcess
  client: DaemonClient
  ownsTransferredSessions?: boolean
}

/** Launcher for `native/orca-terminal-host` (opt-in on every platform via `ORCA_USE_RUST_DAEMON=1`). */
export async function tryLaunchRustDaemon(
  params: RustDaemonLaunchParams,
  resolvedBinPath?: string | null
): Promise<RustDaemonLaunchResult | null> {
  const binPath = resolvedBinPath !== undefined ? resolvedBinPath : await resolveRustDaemonBinary()
  if (!binPath) {
    return null
  }
  const args = buildDaemonScriptArgs(params, binPath)
  // Omit --pid-record / --launch-nonce pair when pidPath is intentionally empty (staging handover).
  const finalArgs = params.pidPath
    ? args
    : args.filter((arg, idx) => {
        if (arg === '--pid-record' || arg === '--launch-nonce') {
          return false
        }
        const prev = args[idx - 1]
        return prev !== '--pid-record' && prev !== '--launch-nonce'
      })
  const daemonEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ORCA_USER_DATA_PATH: params.userDataPath
  }
  removeChromiumDisabledSessionBus(daemonEnv)

  let exited = false
  let child: ChildProcess
  try {
    child = spawnProcess({
      program: binPath,
      args: finalArgs,
      cwd: params.userDataPath,
      detached: true,
      stdio: 'ignore',
      env: daemonEnv
    })
  } catch (error) {
    console.warn('[daemon] failed to spawn orca-terminal-host, falling back to Node:', error)
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'spawn_error'
    })
    return null
  }
  // Absorb async spawn errors (ENOENT/EACCES/ENOEXEC) so main falls back to Node instead of crashing.
  child.on('error', () => {
    exited = true
  })
  child.once('exit', () => {
    exited = true
  })
  child.unref()

  const client = await waitForRustDaemonReady(
    params.socketPath,
    params.tokenPath,
    params.pidPath ? params.launchNonce : null,
    Date.now() + RUST_DAEMON_STARTUP_TIMEOUT_MS,
    () => exited
  )
  if (!client) {
    console.warn('[daemon] orca-terminal-host did not become ready in time; falling back to Node')
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'startup_timeout'
    })
    await terminateLaunchedDaemonChild(child)
    return null
  }
  if (params.pidPath) {
    trackRustNativeDaemonLaunch({ daemon: 'terminal_host', outcome: 'launched', reason: 'ok' })
  }
  return { child, client }
}
