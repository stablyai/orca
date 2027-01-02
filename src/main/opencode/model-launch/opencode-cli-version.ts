import { createHash } from 'node:crypto'
import path from 'node:path'
import {
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV
} from '#shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  getOpenCodeCliCapabilities,
  type OpenCodeCliCapabilities
} from '#shared/agent-launch/startup/opencode-cli-version'
import type { SpawnTrackedTarget } from '../../provider-process/provider-child'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'

export type OpenCodeCliVersionProbe = {
  executablePath: string
  env: NodeJS.ProcessEnv
  cwd?: string
  hostIdentity?: string
  execute?: (
    onStart?: (target: SpawnTrackedTarget) => void
  ) => Promise<{ code: number | null; timedOut: boolean; stdout: string }>
  onSharedStart?: (target: SpawnTrackedTarget) => void
}

type VersionObservation = {
  value?: OpenCodeCliCapabilities
  startingChild?: SpawnTrackedTarget
}
type CachedProbe = {
  expiresAt: number
  result: Promise<OpenCodeCliCapabilities>
  observed: VersionObservation
}

const probes = new Map<string, CachedProbe>()
const CACHE_TTL_MS = 60_000
const MAX_CACHED_PROBES = 128
const PANE_IDENTITY_ENV_KEYS = new Set([
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_LAUNCH_TOKEN',
  ORCA_SCRUB_SAFE_PANE_ENV,
  ORCA_SCRUB_SAFE_LAUNCH_ENV
])

function versionProbeKey(options: OpenCodeCliVersionProbe): string {
  const identity = JSON.stringify([
    options.execute ? 'host-callback' : 'native-process',
    options.hostIdentity ?? process.platform,
    options.executablePath,
    options.cwd,
    Object.entries(options.env)
      .filter(([key]) => !PANE_IDENTITY_ENV_KEYS.has(key))
      .sort(([left], [right]) => left.localeCompare(right))
  ])
  return createHash('sha256').update(identity).digest('hex')
}

function cachedProbe(key: string): CachedProbe | undefined {
  const cached = probes.get(key)
  return cached && cached.expiresAt > Date.now() ? cached : undefined
}

export function peekOpenCodeCliVersion(
  options: OpenCodeCliVersionProbe
): OpenCodeCliCapabilities | undefined {
  return cachedProbe(versionProbeKey(options))?.observed.value
}

export function probeOpenCodeCliVersion(
  options: OpenCodeCliVersionProbe
): Promise<OpenCodeCliCapabilities> {
  const key = versionProbeKey(options)
  const cached = cachedProbe(key)
  if (cached) {
    if (cached.observed.startingChild) {
      options.onSharedStart?.(cached.observed.startingChild)
    }
    return cached.result
  }
  const observed: VersionObservation = {}
  const result = runVersionProbe(options, observed)
  probes.delete(key)
  probes.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result, observed })
  if (probes.size > MAX_CACHED_PROBES) {
    const oldest = probes.keys().next().value
    if (oldest !== undefined) {
      probes.delete(oldest)
    }
  }
  return result
}

async function runVersionProbe(
  options: OpenCodeCliVersionProbe,
  observed: VersionObservation
): Promise<OpenCodeCliCapabilities> {
  try {
    const pathKey = process.platform === 'win32' && options.env.Path !== undefined ? 'Path' : 'PATH'
    const executableDir = path.dirname(options.executablePath)
    const inheritedPath = options.env[pathKey]
    const spec: ProcessSpec = {
      program: options.executablePath,
      args: ['--version'],
      cwd: options.cwd,
      env: {
        ...options.env,
        [pathKey]: inheritedPath
          ? `${executableDir}${path.delimiter}${inheritedPath}`
          : executableDir
      },
      timeoutMs: 5_000,
      maxOutputBytes: 4_096
    }
    // On Windows scanning opencode.exe can block process creation for seconds, so main never does it.
    const result = options.execute
      ? await options.execute((target) => {
          observed.startingChild = target
        })
      : await (windowsDiscovery
          ? windowsDiscovery.runVersion(spec, { limitFromStart: true })
          : runProcess(spec))
    const capabilities = getOpenCodeCliCapabilities(
      result.code === 0 && !result.timedOut ? result.stdout : null
    )
    // A failed WSL probe does not establish that the executable is missing.
    if (!result.timedOut && (result.code === 127 || capabilities.pluginApi !== 'unknown')) {
      observed.value = capabilities
    }
    return capabilities
  } catch {
    return getOpenCodeCliCapabilities(null)
  } finally {
    observed.startingChild = undefined
  }
}
