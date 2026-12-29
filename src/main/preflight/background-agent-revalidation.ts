import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { refreshAtRestCommandContext } from '../native-chat/agent-session-wire/options/at-rest-command-context'
import { captureHostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import type { PreflightRuntimeContext } from './preflight-runtime-target'
import {
  cachedPersistedWindowsPathSegments,
  hasCachedPersistedWindowsPath
} from '../pty/environment/windows-environment-path'
import { detectInstalledAgents, refreshShellPathAndDetectAgents } from './agent-detection'
import type { RefreshAgentsResult } from '#shared/rpc-contract/preflight/preflight-rpc-results'
import type { InstalledAgentDetectionOptions } from './installed-agent-detection'
import { notifyAgentsRefreshedOnHost } from './agents-refreshed-on-host'

// Shorter than renderer's 30 s stale window so cross-window opens coalesce without stacking to 60 s.
const BACKGROUND_REVALIDATION_FRESH_MS = 15_000
const MAX_BACKGROUND_REVALIDATION_CACHE_ENTRIES = 16

const backgroundRevalidationInFlight = new Map<string, Promise<RefreshAgentsResult>>()
const backgroundRevalidationCache = new Map<
  string,
  { result: RefreshAgentsResult; settledAtMs: number; generation: number }
>()
const notifiedResults = new WeakSet<RefreshAgentsResult>()
let backgroundRevalidationGeneration = 0

function haveSameDetectedAgents(
  previous: readonly string[] | undefined,
  next: readonly string[]
): boolean {
  if (!previous || previous.length !== next.length) {
    return false
  }
  const previousSet = new Set(previous)
  return previousSet.size === next.length && next.every((agent) => previousSet.has(agent))
}

function cacheKeyForOptions(options?: InstalledAgentDetectionOptions): string {
  const {
    disabledTuiAgents,
    agentCmdOverrides,
    onlyTuiAgent,
    useCachedPathOnly: _forcedByPassiveRevalidation,
    ...unexpectedOptions
  } = options ?? {}
  // Compile-time check: any new InstalledAgentDetectionOptions field must be added to this key.
  const _exhaustive: Record<string, never> = unexpectedOptions
  void _exhaustive
  const disabled = [...new Set(disabledTuiAgents ?? [])].sort()
  const overrides = Object.entries(agentCmdOverrides ?? {})
    .filter(([, value]) => Boolean(value?.trim()))
    .sort(([a], [b]) => a.localeCompare(b))
  const pathEnv = process.env.PATH ?? process.env.Path ?? ''
  const persistedWindowsPath =
    process.platform === 'win32'
      ? `${hasCachedPersistedWindowsPath() ? '1' : '0'}:${cachedPersistedWindowsPathSegments().join(';')}`
      : ''
  return JSON.stringify([
    process.platform,
    disabled,
    overrides,
    onlyTuiAgent ?? null,
    pathEnv,
    persistedWindowsPath
  ])
}

function storeCacheEntry(key: string, result: RefreshAgentsResult, generation: number): void {
  backgroundRevalidationCache.delete(key)
  if (backgroundRevalidationCache.size >= MAX_BACKGROUND_REVALIDATION_CACHE_ENTRIES) {
    const oldestKey = backgroundRevalidationCache.keys().next().value
    if (oldestKey !== undefined) {
      backgroundRevalidationCache.delete(oldestKey)
    }
  }
  backgroundRevalidationCache.set(key, {
    result,
    settledAtMs: globalThis.performance.now(),
    generation
  })
}

function isHydrationIncomplete(
  result: RefreshAgentsResult,
  previousAgents: readonly TuiAgent[]
): boolean {
  return !result.shellHydrationOk && previousAgents.some((agent) => !result.agents.includes(agent))
}

function assertHydrationComplete(
  result: RefreshAgentsResult,
  previousAgents: readonly TuiAgent[]
): void {
  if (isHydrationIncomplete(result, previousAgents)) {
    throw new Error(`Background shell hydration failed (${result.pathFailureReason})`)
  }
}

async function notifyIfChanged(
  generation: number,
  result: RefreshAgentsResult,
  previousAgents: readonly TuiAgent[]
): Promise<void> {
  if (
    generation !== backgroundRevalidationGeneration ||
    notifiedResults.has(result) ||
    haveSameDetectedAgents(previousAgents, result.agents)
  ) {
    return
  }
  notifiedResults.add(result)
  try {
    await refreshAtRestCommandContext(() => captureHostShellEnvironment())
    notifyAgentsRefreshedOnHost(false)
  } catch (error) {
    notifiedResults.delete(result)
    throw error
  }
}

/** Invalidates passive background caches before an explicit refresh and returns its generation token. */
export function beginExplicitNativeAgentRefresh(): number {
  const generation = ++backgroundRevalidationGeneration
  backgroundRevalidationCache.clear()
  backgroundRevalidationInFlight.clear()
  return generation
}

/** Seeds the passive cache after an explicit native refresh so immediate menu opens reuse it. */
export function recordExplicitNativeAgentRefresh(
  generation: number,
  options: InstalledAgentDetectionOptions | undefined,
  result: RefreshAgentsResult
): void {
  if (generation === backgroundRevalidationGeneration) {
    // Advance generation and drop mid-refresh passive entries so stale generations never linger.
    const nextGeneration = ++backgroundRevalidationGeneration
    backgroundRevalidationCache.clear()
    backgroundRevalidationInFlight.clear()
    // Explicit refresh already refreshed at-rest context and notified host listeners.
    notifiedResults.add(result)
    storeCacheEntry(cacheKeyForOptions(options), result, nextGeneration)
  }
}

/** Coalesced passive revalidation on the native host using cached PATH: 0 registry refreshes, and one login-shell retry after a failed read. */
export async function revalidateNativeAgentsInBackground(
  context: PreflightRuntimeContext | undefined,
  options: InstalledAgentDetectionOptions | undefined,
  previousAgents: readonly TuiAgent[]
): Promise<RefreshAgentsResult> {
  const cacheKey = cacheKeyForOptions(options)
  const cached = backgroundRevalidationCache.get(cacheKey)
  if (cached) {
    const elapsedMs = globalThis.performance.now() - cached.settledAtMs
    if (elapsedMs >= 0 && elapsedMs < BACKGROUND_REVALIDATION_FRESH_MS) {
      assertHydrationComplete(cached.result, previousAgents)
      await notifyIfChanged(cached.generation, cached.result, previousAgents)
      return cached.result
    }
  }
  const inFlight = backgroundRevalidationInFlight.get(cacheKey)
  if (inFlight) {
    const joinGeneration = backgroundRevalidationGeneration
    const result = await inFlight
    assertHydrationComplete(result, previousAgents)
    await notifyIfChanged(joinGeneration, result, previousAgents)
    return result
  }
  const generation = backgroundRevalidationGeneration
  const scanOptions: InstalledAgentDetectionOptions = { ...options, useCachedPathOnly: true }
  const scan = (async (): Promise<RefreshAgentsResult> => {
    const result: RefreshAgentsResult =
      process.platform === 'win32'
        ? await (async (): Promise<RefreshAgentsResult> => {
            const agents = await detectInstalledAgents(context, scanOptions)
            const hydrated = hasCachedPersistedWindowsPath()
            return {
              agents,
              addedPathSegments: [],
              shellHydrationOk: hydrated,
              pathSource: 'sync_seed_only',
              pathFailureReason: hydrated ? 'none' : 'empty_path'
            }
          })()
        : // Retry a failed login-shell read once; it would otherwise hide its agents until an explicit refresh.
          await refreshShellPathAndDetectAgents(context, scanOptions, 'if-failed')
    if (isHydrationIncomplete(result, previousAgents)) {
      return result
    }
    await notifyIfChanged(generation, result, previousAgents)
    // Cache only after change notifications succeed; re-key in case a cold Windows PATH cache healed.
    if (generation === backgroundRevalidationGeneration) {
      storeCacheEntry(cacheKeyForOptions(options), result, generation)
    }
    return result
  })().finally(() => {
    if (backgroundRevalidationInFlight.get(cacheKey) === scan) {
      backgroundRevalidationInFlight.delete(cacheKey)
    }
  })
  backgroundRevalidationInFlight.set(cacheKey, scan)
  const result = await scan
  assertHydrationComplete(result, previousAgents)
  return result
}
