import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../../worker-threads/worker-thread-entry-path'
import { resolveLinuxRustDaemonScopeCommand } from '../executable-host/linux/linux-rust-daemon-scope'
import {
  getMacDaemonBundleRoot,
  materializeMacRustDaemonBundle,
  requiresMacSignedTerminalHostBundle
} from '../executable-host/macos/macos-daemon-bundle'
import { retireOtherMacDaemonCopies } from '../executable-host/macos/macos-daemon-bundle-retirement'
import { launchMacRustDaemonViaLaunchd } from '../executable-host/macos/macos-rust-daemon-launchd'
import { DaemonClient } from '../transport/client/daemon-client'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import {
  relocateRustDaemonBinary,
  shouldRelocateRustDaemonBinary
} from './rust-daemon-binary-relocation'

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

export async function resolveRustDaemonBinary(): Promise<string | null> {
  // Default ON on macOS, Linux, and Windows (`ORCA_USE_RUST_DAEMON=0` kill switch).
  const enabled = process.env.ORCA_USE_RUST_DAEMON !== '0'
  if (!enabled) {
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'disabled_env'
    })
    return null
  }
  if (
    requiresMacSignedTerminalHostBundle({
      platform: process.platform,
      terminalHostBinOverride: process.env.ORCA_TERMINAL_HOST_BIN,
      bunCompiledExecutable: isBunCompiledExecutable(),
      packaged: hasAppEnvironment() && getAppEnvironment().isPackaged()
    })
  ) {
    // Packaged macOS must run the signed `Orca Terminal Host.app` bundle (matching Orca.app's
    // CFBundleIdentifier and designated requirement) so launchd preserves TCC grants without re-prompting.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      const root = getMacDaemonBundleRoot(getAppEnvironment().getPath('userData'))
      const bundle = await materializeMacRustDaemonBundle(root, controller.signal)
      void retireOtherMacDaemonCopies(root, bundle.directory)
      return bundle.execPath
    } catch (error) {
      console.warn(
        '[daemon] failed to materialize signed macOS Rust terminal host bundle; falling back to Node:',
        error
      )
      trackRustNativeDaemonLaunch({
        daemon: 'terminal_host',
        outcome: 'fallback_node',
        reason: 'relocation_failed'
      })
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of rustDaemonCandidates()) {
    try {
      await access(candidate, mode)
      if (shouldRelocateRustDaemonBinary(candidate)) {
        const relocated = await relocateRustDaemonBinary(candidate, binName)
        if (!relocated) {
          trackRustNativeDaemonLaunch({
            daemon: 'terminal_host',
            outcome: 'fallback_node',
            reason: process.platform === 'win32' ? 'windows_relocation_failed' : 'relocation_failed'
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
  child: ChildProcess | null
  client: DaemonClient
  shutdown?: () => Promise<void>
  ownsTransferredSessions?: boolean
}

async function spawnAndWaitForRustDaemon(
  spec: { command: string; args: string[]; env: NodeJS.ProcessEnv },
  params: RustDaemonLaunchParams,
  isScopedAttempt: boolean
): Promise<RustDaemonLaunchResult | null> {
  let exited = false
  let child: ChildProcess
  try {
    child = spawnProcess({
      program: spec.command,
      args: spec.args,
      cwd: params.userDataPath,
      detached: true,
      stdio: 'ignore',
      env: spec.env
    })
  } catch (error) {
    if (!isScopedAttempt) {
      console.warn('[daemon] failed to spawn orca-terminal-host, falling back to Node:', error)
      trackRustNativeDaemonLaunch({
        daemon: 'terminal_host',
        outcome: 'fallback_node',
        reason: 'spawn_error'
      })
    }
    return null
  }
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
    await terminateLaunchedDaemonChild(child)
    return null
  }
  return { child, client, shutdown: () => terminateLaunchedDaemonChild(child) }
}

/** Launcher for `native/orca-terminal-host` (default ON on macOS/Linux; opt-in on Windows). */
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

  if (
    process.platform === 'darwin' &&
    params.macosLoginSessionWatch &&
    hasAppEnvironment() &&
    getAppEnvironment().isPackaged()
  ) {
    const launchdResult = await launchMacRustDaemonViaLaunchd({
      binPath,
      args: finalArgs,
      env: daemonEnv,
      userDataPath: params.userDataPath,
      socketPath: params.socketPath,
      tokenPath: params.tokenPath,
      launchNonce: params.launchNonce,
      expectedLaunchNonce: params.pidPath ? params.launchNonce : null
    })
    if (launchdResult) {
      if (params.pidPath) {
        trackRustNativeDaemonLaunch({ daemon: 'terminal_host', outcome: 'launched', reason: 'ok' })
      }
      return { child: null, client: launchdResult.client, shutdown: launchdResult.shutdown }
    }
    // On packaged macOS, do not fall through to a bare spawn that would lose update-safe TCC attribution.
    return null
  }

  if (process.platform === 'linux') {
    const scopedSpec = await resolveLinuxRustDaemonScopeCommand(
      binPath,
      finalArgs,
      params.launchNonce,
      daemonEnv
    )
    if (scopedSpec) {
      const scopedResult = await spawnAndWaitForRustDaemon(scopedSpec, params, true)
      if (scopedResult) {
        if (params.pidPath) {
          trackRustNativeDaemonLaunch({
            daemon: 'terminal_host',
            outcome: 'launched',
            reason: 'ok'
          })
        }
        return scopedResult
      }
      console.warn(
        '[daemon] durable systemd scope for orca-terminal-host failed; retrying directly'
      )
    }
  }

  const directResult = await spawnAndWaitForRustDaemon(
    { command: binPath, args: finalArgs, env: daemonEnv },
    params,
    false
  )
  if (!directResult) {
    console.warn('[daemon] orca-terminal-host did not become ready in time; falling back to Node')
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'startup_timeout'
    })
    return null
  }
  if (params.pidPath) {
    trackRustNativeDaemonLaunch({ daemon: 'terminal_host', outcome: 'launched', reason: 'ok' })
  }
  return directResult
}
