import { access, constants } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

export const METERED_NETWORK_PROBE_TIMEOUT_MS = 2_500
export const METERED_RECHECK_COOLDOWN_MS = 15 * 60 * 1000
const MAX_PROBE_OUTPUT_BYTES = 4_096

// WinRT types load only in Windows PowerShell 5.1, not pwsh.
const WINDOWS_COST_SCRIPT =
  '$null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]; ' +
  '$p = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile(); ' +
  "if ($p) { $c = $p.GetConnectionCost(); '{0} {1} {2}' -f $c.NetworkCostType, $c.Roaming, $c.OverDataLimit }"

const LINUX_BUSCTL_PATHS = ['/usr/bin/busctl', '/bin/busctl'] as const

const LINUX_METERED_ARGS = [
  'get-property',
  'org.freedesktop.NetworkManager',
  '/org/freedesktop/NetworkManager',
  'org.freedesktop.NetworkManager',
  'Metered'
]

export type MeteredNetworkProbeDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  exists?: (filePath: string) => boolean | Promise<boolean>
  run?: (spec: ProcessSpec) => Promise<Pick<ProcessResult, 'code' | 'stdout' | 'timedOut'>>
}

const isExecutableFile = (filePath: string): Promise<boolean> =>
  access(filePath, constants.X_OK).then(
    () => true,
    () => false
  )

async function resolveLinuxBusctlPath(
  exists: (filePath: string) => boolean | Promise<boolean>
): Promise<string | null> {
  for (const candidate of LINUX_BUSCTL_PATHS) {
    if (await exists(candidate)) {
      return candidate
    }
  }
  return null
}

export function parseWindowsConnectionCost(stdout: string): boolean {
  const [costType, roaming, overDataLimit] = stdout.trim().split(/\s+/)
  return (
    costType === 'Fixed' ||
    costType === 'Variable' ||
    roaming?.toLowerCase() === 'true' ||
    overDataLimit?.toLowerCase() === 'true'
  )
}

// NMMetered: 1 = yes, 3 = guess-yes; 0/2/4 = unknown/no/guess-no.
export function parseLinuxNetworkManagerMetered(stdout: string): boolean {
  const value = stdout.trim()
  return value === 'u 1' || value === 'u 3'
}

/** Returns true only when the OS reports a metered internet connection; fails open to false. */
export async function isMeteredNetwork(deps: MeteredNetworkProbeDeps = {}): Promise<boolean> {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32' && platform !== 'linux') {
    return false
  }
  const program =
    platform === 'win32'
      ? windowsPowerShellPath(deps.env)
      : await resolveLinuxBusctlPath(deps.exists ?? isExecutableFile)
  if (!program) {
    return false
  }
  const spec: ProcessSpec = {
    program,
    args:
      platform === 'win32'
        ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_COST_SCRIPT]
        : LINUX_METERED_ARGS,
    timeoutMs: deps.timeoutMs ?? METERED_NETWORK_PROBE_TIMEOUT_MS,
    maxOutputBytes: MAX_PROBE_OUTPUT_BYTES,
    killOnOutputLimit: true,
    stdio: ['ignore', 'pipe', 'ignore']
  }
  try {
    const result = await (deps.run ?? runProcess)(spec)
    if (result.timedOut || result.code !== 0) {
      return false
    }
    return platform === 'win32'
      ? parseWindowsConnectionCost(result.stdout)
      : parseLinuxNetworkManagerMetered(result.stdout)
  } catch {
    return false
  }
}

export type MeteredDownloadCallbacks = {
  isBlocked: () => boolean
  canDownloadAutomatically: () => boolean
  isRequired: () => boolean
  revealOffer: () => void
  onDeferred: () => void
  proceed: () => void
}

type MeteredDeferral = {
  version: string
  deferredAt: number | null
  reported: boolean
}

/** Bounds metered probes per deferral cooldown and fences stale probe completions. */
export class MeteredDownloadGate {
  private probeId = 0
  private probe: { id: number; version: string; callbacks: MeteredDownloadCallbacks } | null = null
  private deferred: MeteredDeferral | null = null

  constructor(
    private readonly probeNetwork: () => Promise<boolean> = isMeteredNetwork,
    private readonly now: () => number = Date.now,
    private readonly recheckCooldownMs: number = METERED_RECHECK_COOLDOWN_MS
  ) {}

  private isCooldownActive(deferredAt: number | null): boolean {
    if (deferredAt === null) {
      return false
    }
    const elapsed = this.now() - deferredAt
    return elapsed >= 0 && elapsed < this.recheckCooldownMs
  }

  isDeferred(version: string): boolean {
    return (
      this.deferred !== null &&
      this.deferred.version === version &&
      this.isCooldownActive(this.deferred.deferredAt)
    )
  }

  wasDeferred(version: string): boolean {
    return this.deferred?.version === version
  }

  hasPendingProbe(): boolean {
    return this.probe !== null
  }

  syncOffer(version: string): void {
    if (this.deferred?.version !== version) {
      this.deferred = null
    }
  }

  allowRecheck(): void {
    if (this.deferred) {
      this.deferred = { ...this.deferred, deferredAt: null }
    }
  }

  cancelProbe(): void {
    this.probeId += 1
    this.probe = null
  }

  clear(): void {
    this.cancelProbe()
    this.deferred = null
  }

  gateAutomaticDownload(version: string, callbacks: MeteredDownloadCallbacks): void {
    if (this.isDeferred(version)) {
      callbacks.revealOffer()
      return
    }
    if (this.probe?.version === version) {
      this.probe.callbacks = callbacks
      return
    }
    if (this.deferred?.version === version) {
      this.deferred = { ...this.deferred, deferredAt: null }
    }
    const id = (this.probeId += 1)
    this.probe = { id, version, callbacks }
    void this.probeNetwork()
      .catch(() => false)
      .then((metered) => {
        const active = this.probe
        if (active?.id !== id || this.probeId !== id) {
          return
        }
        this.probe = null
        const latest = active.callbacks
        if (latest.isBlocked()) {
          return
        }
        if (!latest.canDownloadAutomatically()) {
          latest.revealOffer()
        } else if (metered && !latest.isRequired()) {
          const alreadyReported = this.deferred?.version === version && this.deferred.reported
          this.deferred = { version, deferredAt: this.now(), reported: true }
          if (!alreadyReported) {
            latest.onDeferred()
          }
          latest.revealOffer()
        } else {
          this.deferred = null
          latest.proceed()
        }
      })
  }
}
