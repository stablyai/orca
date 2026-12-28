import { access, constants } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

export const METERED_NETWORK_PROBE_TIMEOUT_MS = 2_500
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
