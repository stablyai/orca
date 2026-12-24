import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { runForegroundIdentityProbe } from './foreground-process-executable-reader'

const MAX_CACHE_ENTRIES = 64

type ForegroundExecutableProbe = (args: {
  agent: TuiAgent
  executablePath: string
  probeArgs: readonly string[]
  timeoutMs?: number
}) => Promise<boolean | null>

const verifiedCache = new Map<string, boolean>()
const verifiedInFlight = new Map<string, Promise<boolean>>()

function setBoundedCache(key: string, verified: boolean): void {
  if (verifiedCache.has(key)) {
    verifiedCache.delete(key)
  } else if (verifiedCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = verifiedCache.keys().next().value
    if (oldest !== undefined) {
      verifiedCache.delete(oldest)
    }
  }
  verifiedCache.set(key, verified)
}

export async function verifyCachedForegroundExecutableProbe(args: {
  cacheKey: string
  agent: TuiAgent
  executablePath: string
  probeArgs: readonly string[]
  deadlineMs?: number
  probeExecutable?: ForegroundExecutableProbe
}): Promise<boolean> {
  const cached = verifiedCache.get(args.cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const probeBudgetMs = args.deadlineMs === undefined ? undefined : args.deadlineMs - Date.now()
  if (probeBudgetMs !== undefined && probeBudgetMs <= 0) {
    return false
  }
  const waitForProbe = (probePromise: Promise<boolean>): Promise<boolean> => {
    if (args.deadlineMs === undefined) {
      return probePromise
    }
    const remainingMs = args.deadlineMs - Date.now()
    if (remainingMs <= 0) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), remainingMs)
      const settle = (value: boolean): void => {
        clearTimeout(timer)
        resolve(value)
      }
      probePromise.then(settle, () => settle(false))
    })
  }
  const existing = verifiedInFlight.get(args.cacheKey)
  if (existing) {
    return waitForProbe(existing)
  }
  const probeFn = args.probeExecutable ?? runForegroundIdentityProbe
  const run = (async () => {
    const verdict = await probeFn({
      agent: args.agent,
      executablePath: args.executablePath,
      probeArgs: args.probeArgs,
      ...(probeBudgetMs !== undefined ? { timeoutMs: probeBudgetMs } : {})
    })
    if (verdict === null) {
      return false
    }
    setBoundedCache(args.cacheKey, verdict)
    return verdict
  })()
  verifiedInFlight.set(args.cacheKey, run)
  try {
    return await waitForProbe(run)
  } finally {
    if (verifiedInFlight.get(args.cacheKey) === run) {
      verifiedInFlight.delete(args.cacheKey)
    }
  }
}

export function resetForegroundExecutableProbeCache(): void {
  verifiedCache.clear()
  verifiedInFlight.clear()
}
