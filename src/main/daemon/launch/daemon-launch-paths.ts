import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  ensurePrivateDir,
  PRIVATE_DIR_MODE,
  tightenPathModeAsync
} from '../endpoint/publication/daemon-private-file-modes'
import { scheduleTerminalHistoryPermissionRepair } from '../history/storage/terminal-history-permission-repair'
import { getDaemonLogFilePath } from '../../observability/logs-directory'
import { daemonSocketConnectPath } from '../endpoint/publication/daemon-socket-endpoint-path'
import { daemonRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { DaemonClient } from '../transport/client/daemon-client'
import { daemonRecoveryProbeTimeoutMs } from './daemon-recovery-budget'
import { remainingDaemonRequestTimeoutMs } from './daemon-request-deadline'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'

export function getDaemonRuntimeDirPath(): string {
  return daemonRuntimeDirFor(getAppEnvironment().getPath('userData'))
}

export function getDaemonRuntimeDir(): string {
  const dir = getDaemonRuntimeDirPath()
  ensurePrivateDir(dir)
  return dir
}

export function getDaemonHistoryDirPath(): string {
  return join(getAppEnvironment().getPath('userData'), 'terminal-history')
}

export function getDaemonHistoryDir(): string {
  const dir = getDaemonHistoryDirPath()
  ensurePrivateDir(dir)
  // Schedule one deferred permission sweep per host, including WSL and SSH servers.
  void scheduleTerminalHistoryPermissionRepair(dir)
  return dir
}

/** Tightens an already-existing POSIX history root and schedules its deferred repair on idle boots. */
export async function repairExistingDaemonHistoryDirPermissions(): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const dir = getDaemonHistoryDirPath()
  try {
    await access(dir)
  } catch {
    return
  }
  await tightenPathModeAsync(dir, PRIVATE_DIR_MODE)
  void scheduleTerminalHistoryPermissionRepair(dir)
}

export type DaemonEntryFileName = 'daemon-entry.js' | 'daemon-relay-entry.js'

export function getDaemonEntryPath(entryFileName: DaemonEntryFileName = 'daemon-entry.js'): string {
  const appPath = getAppEnvironment().getAppPath()
  // Electron needs the unpacked script; packaged orcad has no asar to redirect.
  const basePath = appPath.includes('app.asar')
    ? appPath.replace('app.asar', 'app.asar.unpacked')
    : appPath
  const directEntryPath = join(basePath, entryFileName)
  return existsSync(directEntryPath)
    ? directEntryPath
    : join(basePath, 'out', 'main', entryFileName)
}

/** Recycle drained stale packaged daemons on every platform: on macOS for TCC, everywhere so a
 *  daemon kept busy across an update stops running the old code once it goes idle (#57828). */
export function resolveStaleDaemonRecycleVersion(): string | null {
  const environment = getAppEnvironment()
  return environment.isPackaged() ? environment.getVersion() : null
}

export function daemonLogArgs(): string[] {
  const disabled = (process.env.ORCA_DIAGNOSTICS_DISABLED ?? '').trim().toLowerCase()
  return disabled === '1' || disabled === 'true' ? [] : ['--log-file', getDaemonLogFilePath()]
}

// Keep deadline clamps aligned with the default probe budget.
export const DAEMON_SOCKET_PROBE_TIMEOUT_MS = 1_000

// A connection proves reachability; authentication and health need separate checks.
export async function probeDaemonSocket(
  socketPath: string,
  timeoutMs = DAEMON_SOCKET_PROBE_TIMEOUT_MS
): Promise<boolean> {
  if (process.platform !== 'win32') {
    try {
      await access(socketPath)
    } catch {
      return false
    }
  }
  return new Promise<boolean>((resolve) => {
    const socket = connect({ path: daemonSocketConnectPath(socketPath) })
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (alive: boolean, destroy = false): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.removeListener('connect', onConnect)
      socket.removeListener('error', onError)
      if (destroy) {
        socket.destroy()
      }
      resolve(alive)
    }
    const onConnect = (): void => finish(true, true)
    const onError = (): void => finish(false)
    timer = setTimeout(() => finish(false, true), timeoutMs)
    socket.on('connect', onConnect)
    socket.on('error', onError)
  })
}

// Require the startup deadline: client defaults exceed the recovery budget.
export async function getAliveDaemonSessionCount(
  socketPath: string,
  tokenPath: string,
  recoveryDeadlineMs: number,
  protocolVersion = PROTOCOL_VERSION,
  onLiveOwnerObserved?: (owner: NonNullable<ReturnType<DaemonClient['getDaemonIdentity']>>) => void,
  onFailure?: (error: unknown) => void
): Promise<number | null> {
  const client = new DaemonClient({
    socketPath,
    tokenPath,
    protocolVersion,
    assertControlIdentity: (identity) => {
      if (identity) {
        onLiveOwnerObserved?.(identity)
      }
    }
  })
  // Share one budget so a wedged handshake cannot leave the request a fresh 30 seconds.
  const probeTimeoutMs = daemonRecoveryProbeTimeoutMs(recoveryDeadlineMs)
  const probeDeadlineMs = Date.now() + probeTimeoutMs
  try {
    await client.ensureConnectedWithin(probeTimeoutMs)
    const result = await client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(probeDeadlineMs)
    )
    return countLiveDaemonSessions(result)
  } catch (error) {
    onFailure?.(error)
    return null
  } finally {
    client.disconnect()
  }
}
