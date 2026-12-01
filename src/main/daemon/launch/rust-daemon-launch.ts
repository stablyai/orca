import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import {
  getDaemonHostRootDir,
  isPackagedElectronWin32
} from '../executable-host/windows/daemon-host-relocation'
import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { DaemonClient } from '../transport/client/daemon-client'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'

const RUST_DAEMON_STARTUP_TIMEOUT_MS = 5_000
const RUST_DAEMON_POLL_INTERVAL_MS = 40

function rustDaemonCandidates(): string[] {
  const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
  const resourcesPath =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : null
  return [
    ...(process.env.ORCA_TERMINAL_HOST_BIN ? [process.env.ORCA_TERMINAL_HOST_BIN] : []),
    ...(resourcesPath ? [join(resourcesPath, 'bin', binName)] : []),
    resolve(process.cwd(), 'native', 'orca-terminal-host', '.build', process.arch, binName),
    resolve(process.cwd(), 'native', 'orca-terminal-host', 'target', 'release', binName)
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
  if (process.env.ORCA_USE_RUST_DAEMON !== '1') {
    return null
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of rustDaemonCandidates()) {
    try {
      await access(candidate, mode)
      if (isPackagedElectronWin32()) {
        return await relocatePackagedWindowsRustBinary(candidate)
      }
      return candidate
    } catch {
      // Try next candidate path.
    }
  }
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
}

/** Opt-in launcher for `native/orca-terminal-host` (`ORCA_USE_RUST_DAEMON=1`); returns null to fall back to Node. */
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
    await terminateLaunchedDaemonChild(child)
    return null
  }
  return { child, client }
}

/**
 * Moves all live Unix PTYs from an incumbent daemon (Node or older Rust) into a fresh
 * `orca-terminal-host` via SCM_RIGHTS without killing any running shells, then atomically
 * rebinds the canonical daemon endpoint. Returns null if handover cannot complete safely.
 */
export async function tryLiveHandoverToRustDaemon(
  params: RustDaemonLaunchParams,
  binPath: string,
  beforeHandover?: () => void
): Promise<RustDaemonLaunchResult | null> {
  if (process.platform === 'win32') {
    return null
  }
  const existingEntry = (await readDaemonPidRecordAsync(params.pidPath))?.entryPath
  if (!existingEntry || existingEntry === binPath) {
    return null
  }
  beforeHandover?.()
  const shortId = randomBytes(4).toString('hex')
  const sockDir = dirname(params.socketPath)
  const stagingSocket = join(sockDir, `.ho-${shortId}.sock`)
  const stagingTokenPath = join(sockDir, `.ho-${shortId}.tok`)
  const cleanupStagingFiles = async (): Promise<void> => {
    await rm(stagingSocket, { force: true }).catch(() => {})
    await rm(stagingTokenPath, { force: true }).catch(() => {})
  }

  const staged = await tryLaunchRustDaemon(
    {
      ...params,
      socketPath: stagingSocket,
      tokenPath: stagingTokenPath,
      // Omit pidPath during staging; rebindEndpoint writes the canonical PID record atomically.
      pidPath: ''
    },
    binPath
  )
  if (!staged) {
    await cleanupStagingFiles()
    return null
  }

  let exportedCount = 0
  let rebound = false
  const incumbent = new DaemonClient({
    socketPath: params.socketPath,
    tokenPath: params.tokenPath
  })
  try {
    const stagingToken = (await readFile(stagingTokenPath, 'utf8')).trim()
    await incumbent.ensureConnectedWithin(3_000)
    const exportRes = await incumbent.request<{ exported: number; sessionIds: string[] }>(
      'exportSessions',
      {
        targetSocketPath: stagingSocket,
        targetToken: stagingToken,
        senderBinPath: binPath
      }
    )
    exportedCount = exportRes?.exported ?? 0
    const retireRes = await incumbent.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
    incumbent.disconnect()
    if (retireRes?.retiring !== true) {
      throw new Error('Incumbent daemon did not retire cleanly after exportSessions')
    }

    // Wait briefly for the retiring incumbent to close its listener before rebinding canonical path.
    const rebindDeadline = Date.now() + 5_000
    while (Date.now() < rebindDeadline) {
      try {
        await staged.client.request('rebindEndpoint', {
          socketPath: params.socketPath,
          tokenPath: params.tokenPath,
          pidPath: params.pidPath
        })
        rebound = true
        break
      } catch {
        await new Promise((r) => setTimeout(r, 40))
      }
    }
    if (!rebound) {
      throw new Error('Timed out rebinding canonical daemon socket after live handover')
    }
    await cleanupStagingFiles()
    // Reconnect a fresh client to the canonical endpoint so the returned client owns canonical paths.
    staged.client.disconnect()
    const canonicalClient = new DaemonClient({
      socketPath: params.socketPath,
      tokenPath: params.tokenPath
    })
    await canonicalClient.ensureConnectedWithin(3_000)
    return { child: staged.child, client: canonicalClient }
  } catch (error) {
    incumbent.disconnect()
    staged.client.disconnect()
    if (exportedCount === 0) {
      console.warn(
        '[daemon] live PTY handover to orca-terminal-host failed; preserving incumbent:',
        error
      )
      await terminateLaunchedDaemonChild(staged.child)
      await cleanupStagingFiles()
    } else {
      // Once sessions were transferred, staged.child is their sole PTY owner — never kill it.
      console.error(
        '[daemon] live PTY handover failed after transferring sessions; keeping staged Rust daemon alive:',
        error
      )
      if (rebound) {
        await cleanupStagingFiles()
      }
    }
    return null
  }
}
