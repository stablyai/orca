import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  canProbeOverrideWithPrefixArgs,
  getAgentExecutableIdentityProbe,
  parseAgentIdentityOverrideCommand,
  type AgentExecutableIdentityProbe
} from '../../shared/agent-launch/catalog/agent-executable-identity'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import { runCliFsReadsAsync } from '../../shared/shell/command-resolution/cli-fs-reads'
import {
  cliCommandsLookup,
  cliRuntimePathPairing
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveCommandOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import { readGuestWindowsDriveMounts } from '../wsl/filesystem/wsl-guest-windows-drive-path'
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

function expandHomeCommand(command: string, platform: NodeJS.Platform): string {
  return command.startsWith('~/') || (platform === 'win32' && command.startsWith('~\\'))
    ? path.join(homedir(), command.slice(2))
    : command
}

async function resolveLocalExecutablePath(command: string): Promise<string | null> {
  const env = buildLocalPreflightEnv()
  const onPath = await resolveCommandOnLocalPath(command, { env })
  if (onPath) {
    return onPath
  }
  if (hasPathSeparatorToken(command)) {
    return null
  }
  // Match agent-command-detection.ts fallback order for cold GUI launches.
  const guestMounts = readGuestWindowsDriveMounts()
  const pathEnv = guestMounts.length > 0 ? buildLocalPreflightEnv(guestMounts)?.PATH : undefined
  try {
    const resolved = await runCliFsReadsAsync(
      cliCommandsLookup([command], {
        ...(pathEnv === undefined ? {} : { pathEnv }),
        skipPathSearch: true
      })
    )
    const candidate = resolved.get(command)
    return candidate && path.isAbsolute(candidate) ? candidate : null
  } catch {
    return null
  }
}

async function readExecutableStamp(executablePath: string): Promise<string | null> {
  try {
    const stats = await stat(executablePath)
    if (!stats.isFile()) {
      return null
    }
    return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(':')
  } catch {
    return null
  }
}

function envCacheKey(extraEnv: Record<string, string> | undefined): string {
  if (!extraEnv) {
    return ''
  }
  return JSON.stringify(Object.entries(extraEnv).sort(([a], [b]) => a.localeCompare(b)))
}

async function readInvocationStamp(
  executablePath: string,
  args: readonly string[],
  probeArgsCount: number
): Promise<string | null> {
  const binaryStamp = await readExecutableStamp(executablePath)
  if (!binaryStamp) {
    return null
  }
  const prefixArgs = args.slice(0, Math.max(0, args.length - probeArgsCount))
  if (prefixArgs.length === 0) {
    return binaryStamp
  }
  const argStamps = await Promise.all(
    prefixArgs
      .filter((arg) => !arg.startsWith('-'))
      .map(
        async (arg) => (await readExecutableStamp(expandHomeCommand(arg, process.platform))) ?? ''
      )
  )
  return `${binaryStamp}|${argStamps.join('|')}`
}

async function probeLocalExecutable(
  agent: TuiAgent,
  probe: AgentExecutableIdentityProbe,
  executablePath: string,
  args: readonly string[],
  extraEnv?: Record<string, string>
): Promise<boolean> {
  const stamp = await readInvocationStamp(executablePath, args, probe.args.length)
  if (!stamp) {
    return false
  }
  const cacheKey = `local:${agent}:${executablePath}:${JSON.stringify(args)}:${envCacheKey(extraEnv)}`
  const cached = localIdentityCache.get(cacheKey)
  if (cached?.stamp === stamp) {
    return cached.verified
  }
  const inFlightKey = `${cacheKey}:${stamp}`
  const existing = identityProbesInFlight.get(inFlightKey)
  if (existing) {
    return existing
  }
  const run = (async () => {
    try {
      const baseEnv = await runCliFsReadsAsync(
        cliRuntimePathPairing(executablePath, buildLocalPreflightEnv() ?? { ...process.env })
      )
      const result = await runProcess(
        {
          program: executablePath,
          args,
          env: extraEnv ? { ...baseEnv, ...extraEnv } : baseEnv,
          // Prevent hung or non-exiting binaries from stranding child processes on timeout.
          terminationBarrier: true,
          timeoutMs: IDENTITY_PROBE_TIMEOUT_MS,
          maxOutputBytes: IDENTITY_PROBE_MAX_OUTPUT_BYTES
        },
        'head'
      )
      if (result.timedOut) {
        return false
      }
      const verified =
        result.code === 0 && probe.matchesOutput(`${result.stdout}\n${result.stderr}`)
      setBoundedCache(cacheKey, { stamp, verified })
      return verified
    } catch {
      return false
    }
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
  wslTarget: WslPreflightTarget | null
): Promise<boolean> {
  if (wslTarget) {
    const envKey = envCacheKey(extraEnv)
    if (
      await probeWslAgentExecutableIdentity(
        agent,
        probe,
        wslTarget,
        command,
        probe.args,
        envKey,
        extraEnv
      )
    ) {
      return true
    }
    if (canProbeOverrideWithPrefixArgs(prefixArgs)) {
      return probeWslAgentExecutableIdentity(
        agent,
        probe,
        wslTarget,
        command,
        [...prefixArgs, ...probe.args],
        envKey,
        extraEnv
      )
    }
    return false
  }
  const executablePath = await resolveLocalExecutablePath(
    expandHomeCommand(command, process.platform)
  )
  if (!executablePath) {
    return false
  }
  if (await probeLocalExecutable(agent, probe, executablePath, probe.args, extraEnv)) {
    return true
  }
  if (canProbeOverrideWithPrefixArgs(prefixArgs)) {
    const expandedPrefixArgs = prefixArgs.map((arg) => expandHomeCommand(arg, process.platform))
    return probeLocalExecutable(
      agent,
      probe,
      executablePath,
      [...expandedPrefixArgs, ...probe.args],
      extraEnv
    )
  }
  return false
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
    if (!parsed) {
      return false
    }
    return verifyInvocation(
      target.agent,
      probe,
      parsed.command,
      parsed.prefixArgs,
      parsed.env,
      wslTarget
    )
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
    localIdentityCache.clear()
  }
  invalidateWslAgentExecutableIdentityCache(wslDistro)
}

/** @internal - tests need an isolated identity probe cache between cases. */
export function _resetAgentExecutableIdentityCache(): void {
  localIdentityCache.clear()
  identityProbesInFlight.clear()
  _resetWslAgentExecutableIdentityCache()
}
