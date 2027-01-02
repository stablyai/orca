import { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../lib/background-probe-no-install-env'
import {
  installedManagedAgentVersion,
  launchReleasesPending,
  managedAgentCli
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { resolveInstalledRuntimeReleaseAsync } from '../../node-runtime/managed-runtime-release-async'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readInstalledManagedAgents } from '../../preflight/managed-agent-detection'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'

export type OpenCodeCredentialBackend = 'v1' | 'v2'

const OPEN_CODE_AGENTS = ['opencode', 'opencode2'] as const
type OpenCodeAgent = (typeof OPEN_CODE_AGENTS)[number]
export type OpenCodeAgentEnabled = (agent: OpenCodeAgent) => boolean

// Native runtime processes own separate execution-host caches.
const probes = new Map<
  string,
  { result: Promise<OpenCodeCredentialBackend | null>; expiresAt: number }
>()
const MAX_PROBES = 32

/** disabled-cli: a disabled CLI is never run, so its version is unknown and 'v2' is only a guess. */
type OpenCodeCredentialBackendDetection = {
  backend: OpenCodeCredentialBackend
  source: 'enabled-cli' | 'managed-copy' | 'disabled-cli'
}

export async function detectOpenCodeCredentialBackend(
  environment: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  isAgentEnabled: OpenCodeAgentEnabled = () => true
): Promise<OpenCodeCredentialBackendDetection | null> {
  let foundDisabled = false
  for (const agent of OPEN_CODE_AGENTS) {
    const program = await resolveCommandOnLocalPath(agent, { env: environment, cwd })
    if (!program) {
      continue
    }
    const isEnabled = (): boolean => isAgentEnabled(agent)
    const backend = isEnabled() ? await cachedProbe(program, environment, cwd, isEnabled) : null
    if (isEnabled()) {
      return backend && { backend, source: 'enabled-cli' }
    }
    foundDisabled = true
  }
  if (foundDisabled) {
    return { backend: 'v2', source: 'disabled-cli' }
  }
  const backend = await managedOpenCodeBackend()
  return backend && { backend, source: 'managed-copy' }
}

// Orca's copies serve hosts without one; only child launches get them on PATH. Install proved each
// release answers its folder's version, so nothing runs here.
async function managedOpenCodeBackend(): Promise<OpenCodeCredentialBackend | null> {
  // Until launch reclaim records the releases, read the ones it will record instead of waiting.
  const onDisk = launchReleasesPending() && (await readInstalledManagedAgents())
  const [openCode, openCode2] = await Promise.all(
    (['opencode', 'opencode2'] as const).map(async (agent) => {
      if (!onDisk) {
        return installedManagedAgentVersion(agent)
      }
      if (!onDisk.includes(agent)) {
        return null
      }
      const { runtime } = managedAgentCli(agent)
      const root = runtime.root(getProfileUserDataPath())
      const { release } = await resolveInstalledRuntimeReleaseAsync(root, runtime.pin())
      return release?.version ?? null
    })
  )
  // With both copies installed, which one the user runs is unknown.
  return openCode && openCode2
    ? null
    : backendForMajorVersion((openCode ?? openCode2)?.split('.')[0])
}

function backendForMajorVersion(major: string | undefined): OpenCodeCredentialBackend | null {
  return major === '1' ? 'v1' : major === '2' ? 'v2' : null
}

async function cachedProbe(
  program: string,
  environment: NodeJS.ProcessEnv,
  cwd: string,
  stillEnabled: () => boolean
): Promise<OpenCodeCredentialBackend | null> {
  try {
    // Run the PATH entry itself: mise/Volta/aqua shims link to a manager that dispatches on argv[0].
    const identity = await stat(program)
    if (!stillEnabled()) {
      return null
    }
    const environmentDigest = createHash('sha256')
      .update(JSON.stringify(Object.entries(environment).sort(([a], [b]) => a.localeCompare(b))))
      .digest('hex')
    const key = JSON.stringify([
      program,
      identity.dev,
      identity.ino,
      identity.size,
      identity.mtimeMs,
      identity.ctimeMs,
      cwd,
      environmentDigest
    ])
    const cached = probes.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return await cached.result
    }
    const result = probeBackend(program, environment, cwd)
    const entry = { result, expiresAt: Number.POSITIVE_INFINITY }
    probes.set(key, entry)
    if (probes.size > MAX_PROBES) {
      const oldest = probes.keys().next().value
      if (oldest !== undefined) {
        probes.delete(oldest)
      }
    }
    const backend = await result
    entry.expiresAt = Date.now() + (backend ? 60_000 : 5_000)
    return backend
  } catch {
    return null
  }
}

async function probeBackend(
  program: string,
  environment: NodeJS.ProcessEnv,
  cwd: string
): Promise<OpenCodeCredentialBackend | null> {
  try {
    const spec: ProcessSpec = {
      program,
      args: ['--version'],
      env: { ...environment, ...BACKGROUND_PROBE_NO_INSTALL_ENV },
      cwd,
      timeoutMs: 5_000,
      maxOutputBytes: 1_024
    }
    // On Windows scanning opencode.exe can block process creation for seconds, so main never does it.
    const result = await (windowsDiscovery
      ? windowsDiscovery.runVersion(spec, { limitFromStart: true })
      : runProcess(spec))
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    const version = /^(?:opencode\s+)?v?([12])\.\d+\.\d+(?:[-+][\w.-]+)?$/i.exec(
      result.stdout.trim()
    )
    return backendForMajorVersion(version?.[1])
  } catch {
    return null
  }
}
