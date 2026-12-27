import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isScriptWrapperRuntime,
  normalizeCommandBasename
} from '#shared/agent-launch/catalog/agent-executable-identity'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import { runPreflightScriptInWsl } from './preflight-wsl-command'
import { rethrowWslRefusal } from './preflight-wsl-stop-check'
import {
  buildWslExecutableVerificationScript,
  mergeWslLookupEnv,
  pickWslLookupEnv,
  type WslExecutableVerificationRequest,
  type WslScriptRuntime,
  type WslScriptToken
} from './wsl-agent-executable-identity-script'

const WSL_IDENTITY_PROBE_TIMEOUT_MS = 8_000
const WSL_IDENTITY_CACHE_TTL_MS = 60_000
const MAX_WSL_IDENTITY_CACHE_ENTRIES = 64
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

type WslIdentityCacheEntry = { expiresAt: number; verified: boolean }

const wslIdentityCache = new Map<string, WslIdentityCacheEntry>()
const wslProbesInFlight = new Map<string, Promise<boolean>>()
let wslInvalidationGeneration = 0

export type WslIdentityProbeHomeExpansion = {
  command?: boolean
  args?: readonly boolean[]
}

function tokenSpec(token: string, expandHome: boolean): WslScriptToken {
  return { text: token, expandHome: expandHome && token.startsWith('~/') }
}

function runtimeSpec(
  scriptToken: string,
  scriptExpandHome: boolean,
  runtimeArgs: readonly string[],
  argExpand: (index: number) => boolean,
  argOffset: number
): WslScriptRuntime {
  return {
    script: tokenSpec(scriptToken, scriptExpandHome),
    runtimeArgs: runtimeArgs.map((token, offset) =>
      tokenSpec(token, token.startsWith('~/') && argExpand(argOffset + offset))
    )
  }
}

export function buildWslStaticIdentityScript(
  agent: TuiAgent,
  command: string,
  wrapperPrefixArgs: readonly string[],
  extraEnv?: Record<string, string>,
  homeExpansion?: WslIdentityProbeHomeExpansion
): string {
  const argExpand = (index: number): boolean => homeExpansion?.args?.[index] === true
  const expandCommandHome =
    command.startsWith('~/') && (homeExpansion?.command === undefined || homeExpansion.command)
  const outer = tokenSpec(command, expandCommandHome)
  const outerEnv = pickWslLookupEnv(extraEnv)
  const outerBase = normalizeCommandBasename(command)
  let request: WslExecutableVerificationRequest = { kind: 'invalid' }

  if (wrapperPrefixArgs.length === 0) {
    if (outerBase !== 'env' && !isScriptWrapperRuntime(command)) {
      request = { kind: 'direct', agent, outer, outerEnv }
    }
  } else if (outerBase === 'env') {
    const assignments: Record<string, string> = {}
    let index = 0
    while (index < wrapperPrefixArgs.length && ENV_ASSIGNMENT_RE.test(wrapperPrefixArgs[index])) {
      const assignment = wrapperPrefixArgs[index]
      const equals = assignment.indexOf('=')
      assignments[assignment.slice(0, equals)] = assignment.slice(equals + 1)
      index += 1
    }
    const innerCommand = wrapperPrefixArgs[index]
    if (innerCommand && !innerCommand.startsWith('-')) {
      const innerRest = wrapperPrefixArgs.slice(index + 1)
      const innerEnv = mergeWslLookupEnv(outerEnv, pickWslLookupEnv(assignments))
      const inner = tokenSpec(innerCommand, innerCommand.startsWith('~/') && argExpand(index))
      if (isScriptWrapperRuntime(innerCommand)) {
        const scriptToken = innerRest.at(-1)
        if (scriptToken) {
          const runtimeArgs = innerRest.slice(0, -1)
          request = {
            kind: 'env',
            agent,
            outer,
            outerEnv,
            inner,
            innerEnv,
            script: runtimeSpec(
              scriptToken,
              scriptToken.startsWith('~/') && argExpand(index + innerRest.length),
              runtimeArgs,
              argExpand,
              index + 1
            )
          }
        }
      } else if (innerRest.length === 0) {
        request = { kind: 'env', agent, outer, outerEnv, inner, innerEnv }
      }
    }
  } else if (isScriptWrapperRuntime(command)) {
    const scriptToken = wrapperPrefixArgs.at(-1)
    if (scriptToken) {
      const runtimeArgs = wrapperPrefixArgs.slice(0, -1)
      request = {
        kind: 'runtime',
        agent,
        outer,
        outerEnv,
        script: runtimeSpec(
          scriptToken,
          scriptToken.startsWith('~/') && argExpand(wrapperPrefixArgs.length - 1),
          runtimeArgs,
          argExpand,
          0
        )
      }
    }
  }

  return buildWslExecutableVerificationScript(request, { emitPaths: false })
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
  wslTarget: WslPreflightTarget,
  command: string,
  wrapperPrefixArgs: readonly string[],
  extraEnv?: Record<string, string>,
  homeExpansion?: WslIdentityProbeHomeExpansion
): Promise<boolean> {
  const generation = wslInvalidationGeneration
  const script = buildWslStaticIdentityScript(
    agent,
    command,
    wrapperPrefixArgs,
    extraEnv,
    homeExpansion
  )
  const cacheKey = `wsl:${wslTarget.distro ?? ''}:${agent}:${script}`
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
      const result = await runPreflightScriptInWsl(wslTarget, script, WSL_IDENTITY_PROBE_TIMEOUT_MS)
      if (result.timedOut || result.outputTruncated) {
        return false
      }
      const verified = result.code === 0
      // Never cache negative misses when the WSL login environment failed to resolve.
      const cacheable = verified || result.environmentResolved === true
      if (cacheable && generation === wslInvalidationGeneration) {
        setBoundedCache(cacheKey, {
          expiresAt: Date.now() + WSL_IDENTITY_CACHE_TTL_MS,
          verified
        })
      }
      return verified
    } catch (error) {
      rethrowWslRefusal(error)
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
