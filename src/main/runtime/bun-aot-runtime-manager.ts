import { access, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import {
  getInstalledBunAotRuntimePath,
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  resolveDesktopBunAotRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import type { BunAotRuntimeStatus } from '../../shared/runtime/bun-aot-runtime-contract'
import { track } from '../telemetry/client'
import { downloadAndVerifyBunAotBinary } from './bun-aot-runtime-download'

export const BUN_AOT_STALL_TIMEOUT_MS = 15_000

type SupportedPlatform = 'darwin' | 'linux' | 'win32'
type SupportedArch = 'arm64' | 'x64'

function resolveTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { platform: SupportedPlatform; arch: SupportedArch } | null {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    return null
  }
  if (arch !== 'arm64' && arch !== 'x64') {
    return null
  }
  return { platform, arch }
}

export function bunAotRuntimeInstallPath(
  userDataPath: string,
  appVersion: string,
  platform: NodeJS.Platform = process.platform
): string {
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return join(userDataPath, 'runtime', 'bun-aot', appVersion, `orca-runtime${exeSuffix}`)
}

export function bunAotRuntimeDownloadUrl(
  appVersion: string,
  platform: SupportedPlatform,
  arch: SupportedArch
): string {
  const override = process.env.ORCA_BUN_AOT_RUNTIME_URL?.trim()
  if (override) {
    return override
  }
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return `https://github.com/stablyai/orca/releases/download/v${appVersion}/orca-runtime-${platform}-${arch}${exeSuffix}`
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function trackLifecycle(
  action:
    | 'download_started'
    | 'download_stalled'
    | 'download_cancelled'
    | 'download_failed'
    | 'download_succeeded'
    | 'removed'
    | 'boot_active'
    | 'boot_fallback',
  extra: { duration_ms?: number; bytes?: number; error_code?: string } = {}
): void {
  const target = resolveTarget()
  if (!target) {
    return
  }
  track('bun_aot_runtime_lifecycle', {
    action,
    platform: target.platform,
    arch: target.arch,
    ...extra
  })
}

export async function initializeInstalledBunAotRuntime(options: {
  enabled: boolean
  userDataPath: string
  appVersion: string
}): Promise<void> {
  if (!options.enabled || process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    setInstalledBunAotRuntimePath(null)
    return
  }
  if (!resolveTarget()) {
    setInstalledBunAotRuntimePath(null)
    return
  }
  const installPath = bunAotRuntimeInstallPath(options.userDataPath, options.appVersion)
  if (await fileExists(installPath)) {
    setInstalledBunAotRuntimePath(installPath)
    trackLifecycle('boot_active')
  } else {
    setInstalledBunAotRuntimePath(null)
    trackLifecycle('boot_fallback', { error_code: 'binary_missing' })
  }
}

export class BunAotRuntimeManager {
  private readonly userDataPath: string
  private readonly appVersion: string
  private readonly listeners = new Set<(status: BunAotRuntimeStatus) => void>()
  private abortController: AbortController | null = null
  private current: BunAotRuntimeStatus

  constructor(userDataPath: string, appVersion: string) {
    this.userDataPath = userDataPath
    this.appVersion = appVersion
    const supported = resolveTarget() !== null
    this.current = {
      state: supported ? 'not-installed' : 'unsupported',
      activeInSession: resolveDesktopBunAotRuntimePath() !== null,
      supported,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      binaryPath: getInstalledBunAotRuntimePath(),
      stalledSeconds: 0
    }
  }

  subscribe(listener: (status: BunAotRuntimeStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(next: Partial<BunAotRuntimeStatus>): BunAotRuntimeStatus {
    this.current = {
      ...this.current,
      ...next,
      activeInSession: resolveDesktopBunAotRuntimePath() !== null
    }
    for (const listener of this.listeners) {
      listener(this.current)
    }
    return this.current
  }

  async getStatus(): Promise<BunAotRuntimeStatus> {
    if (!this.current.supported) {
      return this.current
    }
    if (
      this.current.state === 'downloading' ||
      this.current.state === 'stalled' ||
      this.current.state === 'verifying'
    ) {
      return this.current
    }
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    const exists = await fileExists(installPath)
    return this.publish({
      state: exists ? 'ready' : 'not-installed',
      binaryPath: exists ? installPath : null,
      error: null,
      stalledSeconds: 0
    })
  }

  async install(): Promise<BunAotRuntimeStatus> {
    const target = resolveTarget()
    if (!target) {
      return this.publish({ state: 'unsupported', error: 'Unsupported platform or architecture.' })
    }
    if (
      this.current.state === 'downloading' ||
      this.current.state === 'stalled' ||
      this.current.state === 'verifying'
    ) {
      return this.current
    }
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    if (await fileExists(installPath)) {
      return this.publish({ state: 'ready', binaryPath: installPath, error: null })
    }

    const url = bunAotRuntimeDownloadUrl(this.appVersion, target.platform, target.arch)
    const controller = new AbortController()
    this.abortController = controller
    const startedAt = Date.now()
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let stallTracked = false

    const clearStallTimer = (): void => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
    }
    const armStallTimer = (): void => {
      clearStallTimer()
      stallTimer = setTimeout(() => {
        if (!stallTracked) {
          stallTracked = true
          trackLifecycle('download_stalled', {
            duration_ms: Date.now() - startedAt,
            bytes: this.current.downloadedBytes
          })
        }
        this.publish({
          state: 'stalled',
          stalledSeconds: Math.round(BUN_AOT_STALL_TIMEOUT_MS / 1000)
        })
      }, BUN_AOT_STALL_TIMEOUT_MS)
    }

    trackLifecycle('download_started')
    this.publish({
      state: 'downloading',
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      binaryPath: null,
      stalledSeconds: 0
    })
    armStallTimer()

    try {
      const { downloadedBytes, totalBytes } = await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        signal: controller.signal,
        onProgress: (bytes, total) => {
          armStallTimer()
          this.publish({
            state: 'downloading',
            downloadedBytes: bytes,
            totalBytes: total,
            stalledSeconds: 0
          })
        },
        onVerifying: (bytes, total) => {
          clearStallTimer()
          this.publish({ state: 'verifying', downloadedBytes: bytes, totalBytes: total })
        }
      })
      trackLifecycle('download_succeeded', {
        duration_ms: Date.now() - startedAt,
        bytes: downloadedBytes
      })
      return this.publish({
        state: 'ready',
        downloadedBytes,
        totalBytes,
        binaryPath: installPath,
        error: null,
        stalledSeconds: 0
      })
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        trackLifecycle('download_cancelled', {
          duration_ms: Date.now() - startedAt,
          bytes: this.current.downloadedBytes
        })
        return this.publish({
          state: 'not-installed',
          downloadedBytes: 0,
          totalBytes: null,
          error: null,
          binaryPath: null,
          stalledSeconds: 0
        })
      }
      const message = error instanceof Error ? error.message : String(error)
      trackLifecycle('download_failed', {
        duration_ms: Date.now() - startedAt,
        bytes: this.current.downloadedBytes,
        error_code: message.slice(0, 120)
      })
      return this.publish({ state: 'error', error: message, stalledSeconds: 0 })
    } finally {
      clearStallTimer()
      if (this.abortController === controller) {
        this.abortController = null
      }
    }
  }

  cancel(): BunAotRuntimeStatus {
    this.abortController?.abort()
    return this.publish({
      state: 'not-installed',
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      stalledSeconds: 0
    })
  }

  async remove(): Promise<BunAotRuntimeStatus> {
    this.cancel()
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    await rm(installPath, { force: true }).catch(() => {})
    setInstalledBunAotRuntimePath(null)
    trackLifecycle('removed')
    return this.publish({
      state: 'not-installed',
      downloadedBytes: 0,
      totalBytes: null,
      binaryPath: null,
      error: null,
      stalledSeconds: 0
    })
  }
}
