import { basename } from 'node:path'
import type { DeveloperPermissionStatus } from '../../../../shared/app-lifecycle/permissions/developer-permissions-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { probeMacosFullDiskAccess } from '../../../macos-permissions/macos-full-disk-access-status'

const MACOS_BROWSE_FDA_PROBE_TIMEOUT_MS = 1_500
let inFlightDefaultFdaProbe: Promise<DeveloperPermissionStatus> | null = null

function readSharedDefaultFdaStatus(): Promise<DeveloperPermissionStatus> {
  if (!inFlightDefaultFdaProbe) {
    const pending = probeMacosFullDiskAccess()
      .catch((): DeveloperPermissionStatus => 'unknown')
      .finally(() => {
        if (inFlightDefaultFdaProbe === pending) {
          inFlightDefaultFdaProbe = null
        }
      })
    inFlightDefaultFdaProbe = pending
  }
  return inFlightDefaultFdaProbe
}

type NodeErrnoError = Error & {
  code?: string
  syscall?: string
  path?: string
}

function readErrnoDetails(error: unknown): { code?: string; syscall?: string } {
  if (!error || typeof error !== 'object') {
    return {}
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const syscall =
    'syscall' in error && typeof error.syscall === 'string' ? error.syscall : undefined
  return { code, syscall }
}

/** Enrich macOS TCC EPERM browse failures with bounded Full Disk Access diagnostics (Refs #73745). */
export async function enrichMacosServerBrowsePermissionError(
  error: unknown,
  dirPath: string,
  options: {
    platform?: NodeJS.Platform
    execPath?: string
    pid?: number
    probeTimeoutMs?: number
    probeFullDiskAccess?: () => Promise<DeveloperPermissionStatus>
    logWarning?: (message: string, details: Record<string, unknown>) => void
  } = {}
): Promise<unknown> {
  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    return error
  }
  // macOS TCC folder denials raise EPERM; leave POSIX EACCES denials untouched.
  const { code, syscall } = readErrnoDetails(error)
  if (code !== 'EPERM') {
    return error
  }
  const execPath = options.execPath ?? process.execPath
  const pid = options.pid ?? process.pid
  const probeTimeoutMs = options.probeTimeoutMs ?? MACOS_BROWSE_FDA_PROBE_TIMEOUT_MS
  const probePromise = options.probeFullDiskAccess
    ? options.probeFullDiskAccess().catch((): DeveloperPermissionStatus => 'unknown')
    : readSharedDefaultFdaStatus()
  const fullDiskAccess = await withTimeout(probePromise, probeTimeoutMs, 'unknown')
  const isStandaloneRuntime = !execPath.includes('.app/Contents/')
  const logWarning = options.logWarning ?? ((message, details) => console.warn(message, details))
  logWarning('[files.browseServerDir] macOS directory access denied', {
    path: dirPath,
    code,
    syscall,
    pid,
    execPath,
    isStandaloneRuntime,
    fullDiskAccess
  })
  // Keep message concise (<=160 chars) so mobile and desktop inline alerts display it directly.
  const rawExecName = basename(execPath)
  const execName = rawExecName && rawExecName.length <= 20 ? rawExecName : 'the Orca server'
  const message =
    fullDiskAccess === 'granted'
      ? `macOS denied access (EPERM; pid ${pid}, FDA granted). Check folder permissions or restart the Orca host.`
      : isStandaloneRuntime
        ? `macOS denied access (EPERM; pid ${pid}, FDA ${fullDiskAccess}). Allow Full Disk Access for ${execName} or Remote Login, then restart Orca.`
        : `macOS denied access (EPERM; pid ${pid}, FDA ${fullDiskAccess}). Grant Full Disk Access to Orca in System Settings, then restart Orca.`
  const enriched: NodeErrnoError = Object.assign(new Error(message, { cause: error }), {
    code,
    ...(syscall ? { syscall } : {}),
    path: dirPath
  })
  return enriched
}
