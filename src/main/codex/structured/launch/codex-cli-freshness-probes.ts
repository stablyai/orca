import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import {
  isValidAppVersion,
  parseCliVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { agentExecutableStamp } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { readCodexCliVersion } from './codex-cli-installation-error'

export const VERSION_CACHE_TTL_MS = 2_000
const STAMP_CACHE_TTL_MS = 500
// Match agent-cli-installed-version: each --version starts a full CLI runtime.
const versionProbeGate = new PrioritySemaphore(3)

export type CodexFreshnessScopeInput = {
  command: string
  prefixArgs?: readonly string[]
  cwd?: string
}
export type CodexFreshnessProbeTarget = {
  readonly scopeKey: string
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly stamp?: string | null
}

export function parseCodexInitializeVersion(result: unknown): string | null {
  const ua =
    typeof result === 'object' && result !== null && !Array.isArray(result) && 'userAgent' in result
      ? result.userAgent
      : undefined
  const ver =
    typeof ua === 'string'
      ? /^[^\s/]+\/([^\s()]+)/.exec(ua.trim())?.[1]?.replace(/^v/i, '')
      : undefined
  return ver && isValidAppVersion(ver) ? parseCliVersion(ver) : null
}
export function codexFreshnessScopeKey(input: CodexFreshnessScopeInput): string {
  const normalized =
    /[\\/]/.test(input.command) && input.cwd ? resolve(input.cwd, input.command) : input.command
  return JSON.stringify([
    process.platform === 'win32' ? normalized.toLowerCase() : normalized,
    input.prefixArgs ?? []
  ])
}
/** Deduplicates and bounds executable stat and `--version` probes across live Codex sessions. */
export class CodexCliFreshnessProbeCache {
  private readonly cache = new BoundedMap<
    string,
    { value: string | null; expiresAt: number; seq: number }
  >({
    maxEntries: 128
  })
  private readonly inFlight = new Map<string, Promise<string | null>>()
  private generation = 0
  private seq = 0
  constructor(
    private readonly now: () => number = Date.now,
    private readonly probeVersion: typeof readCodexCliVersion = readCodexCliVersion
  ) {}
  clear(): void {
    this.generation += 1
    this.cache.clear()
    this.inFlight.clear()
  }
  private run(
    command: string,
    parts: unknown[],
    ttlMs: number,
    bypass: boolean,
    load: () => Promise<string | null>
  ): Promise<string | null> {
    if (!command) {
      return Promise.resolve(null)
    }
    const cacheKey = JSON.stringify(parts)
    if (!bypass) {
      const cached = this.cache.get(cacheKey)
      if (cached && this.now() < cached.expiresAt) {
        return Promise.resolve(cached.value)
      }
      const existing = this.inFlight.get(cacheKey)
      if (existing) {
        return existing
      }
    }
    const gen = this.generation
    const seq = ++this.seq
    const pending = load()
      .catch(() => null)
      .then((value) => {
        if (this.generation === gen && (this.cache.get(cacheKey)?.seq ?? 0) < seq) {
          this.cache.set(cacheKey, { value, expiresAt: this.now() + ttlMs, seq })
        }
        return value
      })
      .finally(() => {
        if (this.inFlight.get(cacheKey) === pending) {
          this.inFlight.delete(cacheKey)
        }
      })
    if (!bypass) {
      this.inFlight.set(cacheKey, pending)
    }
    return pending
  }
  readStamp(t: CodexFreshnessProbeTarget): Promise<string | null> {
    const cwd = !/[\\/]/.test(t.command) || t.prefixArgs.some((a) => !isAbsolute(a)) ? t.cwd : ''
    return this.run(
      t.command,
      ['stamp', t.scopeKey, cwd, t.env.PATH ?? t.env.Path ?? ''],
      STAMP_CACHE_TTL_MS,
      false,
      () => agentExecutableStamp(t)
    )
  }
  readVersion(t: CodexFreshnessProbeTarget, epoch: number, bypass = false): Promise<string | null> {
    const envEntries = Object.entries(t.env)
      .filter(([k, v]) => v !== undefined && !/^ORCA_(?:AGENT_)?SESSION_/.test(k))
      .sort(([a], [b]) => a.localeCompare(b))
    const envHash = createHash('sha256').update(JSON.stringify(envEntries)).digest('hex')
    const parts = ['version', t.scopeKey, t.cwd, envHash, t.stamp ?? '', epoch]
    return this.run(t.command, parts, VERSION_CACHE_TTL_MS, bypass, async () => {
      const release = await versionProbeGate.acquire(0)
      try {
        return (await this.probeVersion({ ...t, program: t.command })).version
      } finally {
        release()
      }
    })
  }
}
