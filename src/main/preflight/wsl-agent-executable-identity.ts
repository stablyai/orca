import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { AgentExecutableIdentityProbe } from '../../shared/agent-launch/catalog/agent-executable-identity'
import { buildPosixCommandPathLookupScript } from '../../shared/shell/command-resolution/posix-command-path-lookup'
import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import { runPreflightScriptInWsl } from './preflight-wsl-command'

const WSL_IDENTITY_PROBE_TIMEOUT_MS = 8_000
const WSL_IDENTITY_CACHE_TTL_MS = 60_000
const MAX_WSL_IDENTITY_CACHE_ENTRIES = 64

type WslIdentityCacheEntry = { expiresAt: number; verified: boolean }

const wslIdentityCache = new Map<string, WslIdentityCacheEntry>()
const wslProbesInFlight = new Map<string, Promise<boolean>>()
let wslInvalidationGeneration = 0

export type WslIdentityProbeHomeExpansion = {
  command?: boolean
  args?: readonly boolean[]
}

function quoteWslArg(arg: string, expandHome: boolean): string {
  return expandHome && arg.startsWith('~/')
    ? `"$HOME/"${quotePosixShell(arg.slice(2))}`
    : quotePosixShell(arg)
}

export function buildWslIdentityProbeScript(
  command: string,
  args: readonly string[],
  extraEnv?: Record<string, string>,
  homeExpansion?: WslIdentityProbeHomeExpansion
): string {
  const expandHome =
    command.startsWith('~/') && (homeExpansion?.command === undefined || homeExpansion.command)
  const lookup = buildPosixCommandPathLookupScript(
    expandHome
      ? { kind: 'shell-variable', name: '_orca_probe_cmd' }
      : { kind: 'literal', value: command },
    { skipWindowsMountDirs: true }
  )
  // Export override env vars before PATH lookup so `PATH=/opt/step/bin step` resolves from the override PATH.
  const envExports = extraEnv
    ? Object.entries(extraEnv)
        .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
        .map(([key, value]) => `export ${key}=${quotePosixShell(value)}`)
    : []
  const quotedArgs = args
    .map((arg, index) =>
      quoteWslArg(
        arg,
        homeExpansion?.args === undefined
          ? arg.startsWith('~/')
          : homeExpansion.args[index] === true
      )
    )
    .join(' ')
  const execLine = `exec "$resolved"${quotedArgs ? ` ${quotedArgs}` : ''}`
  return [
    buildPosixFallbackPathPrelude(),
    ...envExports,
    ...(expandHome ? [`_orca_probe_cmd="$HOME/"${quotePosixShell(command.slice(2))}`] : []),
    lookup,
    'if [ -z "$resolved" ]; then exit 127; fi',
    execLine
  ].join('\n')
}

function setBoundedCache(key: string, value: WslIdentityCacheEntry): void {
  if (wslIdentityCache.has(key)) {
    wslIdentityCache.delete(key)
  } else if (wslIdentityCache.size >= MAX_WSL_IDENTITY_CACHE_ENTRIES) {
    const oldest = wslIdentityCache.keys().next().value
    if (oldest !== undefined) {
      wslIdentityCache.delete(oldest)
    }
  }
  wslIdentityCache.set(key, value)
}

export async function probeWslAgentExecutableIdentity(
  agent: TuiAgent,
  probe: AgentExecutableIdentityProbe,
  wslTarget: WslPreflightTarget,
  command: string,
  args: readonly string[],
  envKey: string,
  extraEnv?: Record<string, string>,
  homeExpansion?: WslIdentityProbeHomeExpansion
): Promise<boolean> {
  const generation = wslInvalidationGeneration
  const expansionKey = homeExpansion ? JSON.stringify(homeExpansion) : ''
  const cacheKey = `wsl:${wslTarget.distro ?? ''}:${agent}:${command}:${JSON.stringify(args)}:${envKey}:${expansionKey}`
  const cached = wslIdentityCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.verified
  }
  const inFlightKey = `${generation}:${cacheKey}`
  const existing = wslProbesInFlight.get(inFlightKey)
  if (existing) {
    return existing
  }
  const run = (async () => {
    try {
      const result = await runPreflightScriptInWsl(
        wslTarget,
        buildWslIdentityProbeScript(command, args, extraEnv, homeExpansion),
        WSL_IDENTITY_PROBE_TIMEOUT_MS
      )
      if (result.timedOut) {
        return false
      }
      const verified =
        result.code === 0 && probe.matchesOutput(`${result.stdout}\n${result.stderr}`)
      // Never cache negative misses when the WSL login environment failed to resolve.
      const cacheable = verified || result.environmentResolved === true
      if (cacheable && generation === wslInvalidationGeneration) {
        setBoundedCache(cacheKey, {
          expiresAt: Date.now() + WSL_IDENTITY_CACHE_TTL_MS,
          verified
        })
      }
      return verified
    } catch {
      return false
    }
  })()
  wslProbesInFlight.set(inFlightKey, run)
  try {
    return await run
  } finally {
    if (wslProbesInFlight.get(inFlightKey) === run) {
      wslProbesInFlight.delete(inFlightKey)
    }
  }
}

export function invalidateWslAgentExecutableIdentityCache(wslDistro?: string | null): void {
  wslInvalidationGeneration += 1
  if (wslDistro === undefined || wslDistro === null) {
    wslIdentityCache.clear()
    return
  }
  const prefix = `wsl:${wslDistro}:`
  for (const key of wslIdentityCache.keys()) {
    if (key.startsWith(prefix) || key.startsWith('wsl::')) {
      wslIdentityCache.delete(key)
    }
  }
}

export function _resetWslAgentExecutableIdentityCache(): void {
  wslInvalidationGeneration += 1
  wslIdentityCache.clear()
  wslProbesInFlight.clear()
}
