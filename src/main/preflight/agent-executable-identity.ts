import { runProcess } from '@orca/process-host'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  getAgentExecutableIdentityProbe,
  parseAgentIdentityOverrideCommand,
  resolveWrapperProbePrefixArgs,
  type AgentExecutableIdentityProbe,
  type AgentIdentityHomeExpansion
} from '../../shared/agent-launch/catalog/agent-executable-identity'
import { runCliFsReadsAsync } from '../../shared/shell/command-resolution/cli-fs-reads'
import { cliRuntimePathPairing } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  buildAsyncPreflightEnv,
  expandHomeCommand,
  readLocalInvocationStamp,
  resolveLocalExecutablePath
} from './local-agent-executable-resolution'
import {
  _resetWslAgentExecutableIdentityCache,
  invalidateWslAgentExecutableIdentityCache,
  probeWslAgentExecutableIdentity
} from './wsl-agent-executable-identity'

const IDENTITY_PROBE_TIMEOUT_MS = 8_000
const IDENTITY_PROBE_MAX_OUTPUT_BYTES = 32_768
const MAX_IDENTITY_CACHE_ENTRIES = 64

type LocalIdentityCacheEntry = { stamp: string; verified: boolean }

const localIdentityCache = new Map<string, LocalIdentityCacheEntry>()
const identityProbesInFlight = new Map<string, Promise<boolean>>()
let localInvalidationGeneration = 0

export type VerifyAgentExecutableTarget = {
  agent: TuiAgent
  /** Default command names found on the host when no explicit override is configured. */
  defaultCommands: readonly string[]
  /** Raw Settings → Agents command override if configured for this agent. */
  commandOverride?: string
  context?: PreflightRuntimeContext
}

function setBoundedCache(key: string, value: LocalIdentityCacheEntry): void {
  if (localIdentityCache.has(key)) {
    localIdentityCache.delete(key)
  } else if (localIdentityCache.size >= MAX_IDENTITY_CACHE_ENTRIES) {
    const oldest = localIdentityCache.keys().next().value
    if (oldest !== undefined) {
      localIdentityCache.delete(oldest)
    }
  }
  localIdentityCache.set(key, value)
}

function envCacheKey(extraEnv: Record<string, string> | undefined): string {
  return extraEnv
    ? JSON.stringify(Object.entries(extraEnv).sort(([a], [b]) => a.localeCompare(b)))
    : ''
}

async function runLocalExecutableProbe(
  probe: AgentExecutableIdentityProbe,
  executablePath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<boolean | null> {
  try {
    const result = await runProcess(
      {
        program: executablePath,
        args,
        env,
        // Prevent hung or non-exiting binaries from stranding child processes on timeout.
        terminationBarrier: true,
        timeoutMs: IDENTITY_PROBE_TIMEOUT_MS,
        maxOutputBytes: IDENTITY_PROBE_MAX_OUTPUT_BYTES
      },
      'head'
    )
    if (result.timedOut) {
      return null
    }
    return result.code === 0 && probe.matchesOutput(`${result.stdout}\n${result.stderr}`)
  } catch {
    return false
  }
}

async function probeLocalExecutable(
  agent: TuiAgent,
  probe: AgentExecutableIdentityProbe,
  executablePath: string,
  args: readonly string[],
  extraEnv?: Record<string, string>
): Promise<boolean> {
  const generation = localInvalidationGeneration
  const { env: preflightEnv } = await buildAsyncPreflightEnv(extraEnv)
  const runEnv = await runCliFsReadsAsync(
    cliRuntimePathPairing(executablePath, preflightEnv ?? { ...process.env })
  )
  const stamp = await readLocalInvocationStamp(executablePath, args, probe.args.length, runEnv)
  if (!stamp) {
    // Unverifiable dependency: probe directly without reading or writing the cache.
    return (await runLocalExecutableProbe(probe, executablePath, args, runEnv)) === true
  }
  const cacheKey = `local:${agent}:${executablePath}:${JSON.stringify(args)}:${envCacheKey(extraEnv)}`
  const cached = localIdentityCache.get(cacheKey)
  if (cached?.stamp === stamp) {
    return cached.verified
  }
  const inFlightKey = `${generation}:${cacheKey}:${stamp}`
  const existing = identityProbesInFlight.get(inFlightKey)
  if (existing) {
    return existing
  }
  const run = (async () => {
    const verdict = await runLocalExecutableProbe(probe, executablePath, args, runEnv)
    if (verdict === null) {
      return false
    }
    if (generation === localInvalidationGeneration) {
      setBoundedCache(cacheKey, { stamp, verified: verdict })
    }
    return verdict
  })()
  identityProbesInFlight.set(inFlightKey, run)
  try {
    return await run
  } finally {
    if (identityProbesInFlight.get(inFlightKey) === run) {
      identityProbesInFlight.delete(inFlightKey)
    }
  }
}

async function verifyInvocation(
  agent: TuiAgent,
  probe: AgentExecutableIdentityProbe,
  command: string,
  prefixArgs: readonly string[],
  extraEnv: Record<string, string> | undefined,
  wslTarget: WslPreflightTarget | null,
  homeExpansion?: AgentIdentityHomeExpansion
): Promise<boolean> {
  const wrapperPrefix = resolveWrapperProbePrefixArgs(command, prefixArgs)
  if (wslTarget) {
    const envKey = envCacheKey(extraEnv)
    const directExpansion = homeExpansion
      ? { command: homeExpansion.command, args: probe.args.map(() => false) }
      : undefined
    if (
      await probeWslAgentExecutableIdentity(
        agent,
        probe,
        wslTarget,
        command,
        probe.args,
        envKey,
        extraEnv,
        directExpansion
      )
    ) {
      return true
    }
    if (!wrapperPrefix) {
      return false
    }
    const wrapperExpansion = homeExpansion
      ? {
          command: homeExpansion.command,
          args: [
            ...homeExpansion.prefixArgs.slice(0, wrapperPrefix.length),
            ...probe.args.map(() => false)
          ]
        }
      : undefined
    return probeWslAgentExecutableIdentity(
      agent,
      probe,
      wslTarget,
      command,
      [...wrapperPrefix, ...probe.args],
      envKey,
      extraEnv,
      wrapperExpansion
    )
  }
  const executablePath = await resolveLocalExecutablePath(
    homeExpansion?.command ? expandHomeCommand(command, process.platform) : command,
    extraEnv
  )
  if (!executablePath) {
    return false
  }
  if (wrapperPrefix) {
    const expanded = wrapperPrefix.map((arg, index) =>
      homeExpansion?.prefixArgs[index] ? expandHomeCommand(arg, process.platform) : arg
    )
    return probeLocalExecutable(
      agent,
      probe,
      executablePath,
      [...expanded, ...probe.args],
      extraEnv
    )
  }
  return probeLocalExecutable(agent, probe, executablePath, probe.args, extraEnv)
}

/** Verify an agent's selected executable before reporting it as installed. */
export async function verifyDetectedAgentExecutable(
  target: VerifyAgentExecutableTarget
): Promise<boolean> {
  const probe = getAgentExecutableIdentityProbe(target.agent)
  if (!probe) {
    return true
  }
  const wslTarget = getPreflightWslTarget(target.context)
  const platform: NodeJS.Platform = wslTarget ? 'linux' : process.platform

  if (target.commandOverride?.trim()) {
    const parsed = parseAgentIdentityOverrideCommand(target.commandOverride, platform)
    return parsed
      ? verifyInvocation(
          target.agent,
          probe,
          parsed.command,
          parsed.prefixArgs,
          parsed.env,
          wslTarget,
          parsed.homeExpansion
        )
      : false
  }

  for (const command of target.defaultCommands) {
    if (await verifyInvocation(target.agent, probe, command, [], undefined, wslTarget)) {
      return true
    }
  }
  return false
}

/** Drop cached identity verdicts on explicit refresh or WSL environment invalidation. */
export function invalidateAgentExecutableIdentityCache(wslDistro?: string | null): void {
  if (wslDistro === undefined) {
    localInvalidationGeneration += 1
    localIdentityCache.clear()
  }
  invalidateWslAgentExecutableIdentityCache(wslDistro)
}

/** @internal - tests need an isolated identity probe cache between cases. */
export function _resetAgentExecutableIdentityCache(): void {
  localInvalidationGeneration += 1
  localIdentityCache.clear()
  identityProbesInFlight.clear()
  _resetWslAgentExecutableIdentityCache()
}
