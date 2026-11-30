import { spawnProcess } from '@orca/process-host'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DaemonClient } from '../transport/client/daemon-client'
import { holdDaemonAdoptionLease } from './daemon-endpoint-adoption'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'
import type { DaemonProcessHandle } from './daemon-spawner'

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

async function resolveRustDaemonBinary(): Promise<string | null> {
  if (process.env.ORCA_USE_RUST_DAEMON !== '1') {
    return null
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of rustDaemonCandidates()) {
    try {
      await access(candidate, mode)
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
  deadlineMs: number,
  hasExited: () => boolean
): Promise<DaemonClient | null> {
  while (Date.now() < deadlineMs && !hasExited()) {
    const remaining = Math.max(100, deadlineMs - Date.now())
    const client = new DaemonClient({ socketPath, tokenPath })
    try {
      await client.ensureConnectedWithin(Math.min(remaining, 500))
      return client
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

/** Opt-in launcher for `native/orca-terminal-host` (`ORCA_USE_RUST_DAEMON=1`); returns null to fall back to Node. */
export async function tryLaunchRustDaemon(
  params: RustDaemonLaunchParams
): Promise<DaemonProcessHandle | null> {
  const binPath = await resolveRustDaemonBinary()
  if (!binPath) {
    return null
  }
  const args = buildDaemonScriptArgs(params, binPath)
  let exited = false
  const child = spawnProcess({
    program: binPath,
    args,
    cwd: params.userDataPath,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ORCA_USER_DATA_PATH: params.userDataPath }
  })
  child.once('exit', () => {
    exited = true
  })
  child.unref()

  const client = await waitForRustDaemonReady(
    params.socketPath,
    params.tokenPath,
    Date.now() + RUST_DAEMON_STARTUP_TIMEOUT_MS,
    () => exited
  )
  if (!client) {
    console.warn('[daemon] orca-terminal-host did not become ready in time; falling back to Node')
    await terminateLaunchedDaemonChild(child)
    return null
  }
  return await holdDaemonAdoptionLease(
    { shutdown: () => terminateLaunchedDaemonChild(child) },
    {
      socketPath: params.socketPath,
      tokenPath: params.tokenPath,
      pidPath: params.pidPath,
      connectedClient: client
    }
  )
}
