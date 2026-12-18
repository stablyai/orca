import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import {
  isValidAppVersion,
  parseCliVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { isCodexAppFallback } from '../../../../shared/shell/command-resolution/codex-app-launcher'
import { installedManagedAgentCommand } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { agentExecutableStamp } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { readCodexCliVersion } from './codex-cli-installation-error'
import { StaticCodexExecutableCache } from './codex-cli-static-executable'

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
  readonly customCommand?: boolean
  readonly stamp?: string | null
}

const IGNORED_VERSION_ENV_KEY = /^(?:TOPO_|CODEX_HOME$|PWD$|OLDPWD$)/i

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
const resolveCodexCommandPath = (command: string, cwd?: string): string =>
  command && /[\\/]/.test(command) ? resolve(cwd ?? '', command) : command
const normalizeCodexPath = (command: string): string => {
  const resolved = resolveCodexCommandPath(command)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
function isManagedCodexBinary(command: string, activeManaged: string | null): boolean {
  if (!command || !activeManaged || !isAbsolute(command) || !isAbsolute(activeManaged)) {
    return false
  }
  const normalized = normalizeCodexPath(command)
  const active = normalizeCodexPath(activeManaged)
  if (normalized === active) {
    return true
  }
  const binDir = dirname(normalized)
  const releaseDir = dirname(binDir)
  const rootDir = dirname(releaseDir)
  const activeBinDir = dirname(active)
  const activeRootDir = dirname(dirname(activeBinDir))
  return (
    binDir !== releaseDir &&
    releaseDir !== rootDir &&
    rootDir === activeRootDir &&
    basename(binDir) === basename(activeBinDir) &&
    basename(normalized) === basename(active)
  )
}
export function classifyCodexManagedLaunch(
  t: Pick<CodexFreshnessProbeTarget, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'customCommand'>
): {
  resolvedCommand: string
  managed: boolean
  codexAppFallback: boolean
  managedVersion: string | null
} {
  const resolvedCommand = resolveCodexCommandPath(t.command, t.cwd)
  const stock = t.customCommand !== true && t.prefixArgs.length === 0
  const managed =
    stock && isManagedCodexBinary(resolvedCommand, installedManagedAgentCommand('codex'))
  return {
    resolvedCommand,
    managed,
    codexAppFallback:
      stock && !managed && isCodexAppFallback(resolvedCommand, t.env.PATH ?? t.env.Path),
    managedVersion: managed ? parseCliVersion(basename(dirname(dirname(resolvedCommand)))) : null
  }
}
export type CodexManagedFreshness =
  | { kind: 'outdated' }
  | { kind: 'current-managed'; version: string | null }
  | { kind: 'unmanaged' }

export function checkCodexManagedFreshness(
  l: Pick<CodexFreshnessProbeTarget, 'prefixArgs' | 'customCommand'> & {
    resolvedCommand: string
    managed: boolean
    codexAppFallback: boolean
  }
): CodexManagedFreshness {
  const activeManaged = installedManagedAgentCommand('codex')
  const managed =
    l.managed ||
    (l.customCommand !== true &&
      l.prefixArgs.length === 0 &&
      isManagedCodexBinary(l.resolvedCommand, activeManaged))
  if (managed) {
    if (activeManaged === null) {
      return { kind: 'unmanaged' }
    }
    return normalizeCodexPath(l.resolvedCommand) === normalizeCodexPath(activeManaged)
      ? {
          kind: 'current-managed',
          version: parseCliVersion(basename(dirname(dirname(activeManaged))))
        }
      : { kind: 'outdated' }
  }
  return l.codexAppFallback && activeManaged !== null ? { kind: 'outdated' } : { kind: 'unmanaged' }
}
export function codexFreshnessScopeKey(input: CodexFreshnessScopeInput): string {
  const normalized = resolveCodexCommandPath(input.command, input.cwd)
  return JSON.stringify([
    process.platform === 'win32' ? normalized.toLowerCase() : normalized,
    input.prefixArgs ?? []
  ])
}
/** Deduplicates and bounds executable stat and `--version` probes across live Codex sessions. */
export class CodexCliFreshnessProbeCache {
  private readonly cache = new BoundedMap<
    string,
    { value: string | null; expiresAt: number; seq: number; cwdTag?: string }
  >({ maxEntries: 128 })
  private readonly inFlight = new Map<
    string,
    { promise: Promise<string | null>; cwdTag?: string }
  >()
  private readonly cwdMinSeq = new BoundedMap<string, number>({ maxEntries: 128 })
  private readonly staticExecutables = new StaticCodexExecutableCache()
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
    this.cwdMinSeq.clear()
    this.staticExecutables.clear()
  }
  invalidateCwd(scopeKey: string, cwd: string): void {
    const tag = JSON.stringify([scopeKey, normalizeCodexPath(cwd)])
    this.cwdMinSeq.set(tag, ++this.seq)
    for (const map of [this.cache, this.inFlight] as const) {
      for (const [key, entry] of map.entries()) {
        if (entry.cwdTag === tag) {
          map.delete(key)
        }
      }
    }
  }
  private run(
    command: string,
    parts: unknown[],
    ttlFor: (value: string | null) => number,
    bypass: boolean,
    load: () => Promise<string | null>,
    cwdTag?: string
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
        return existing.promise
      }
    }
    const gen = this.generation
    const seq = ++this.seq
    const pending = load()
      .catch(() => null)
      .then((value) => {
        const minSeq = cwdTag ? (this.cwdMinSeq.get(cwdTag) ?? 0) : 0
        if (
          this.generation === gen &&
          seq >= minSeq &&
          (this.cache.get(cacheKey)?.seq ?? 0) < seq
        ) {
          this.cache.set(cacheKey, {
            value,
            expiresAt: this.now() + ttlFor(value),
            seq,
            ...(cwdTag ? { cwdTag } : {})
          })
        }
        return value
      })
      .finally(() => {
        if (this.inFlight.get(cacheKey)?.promise === pending) {
          this.inFlight.delete(cacheKey)
        }
      })
    if (!bypass) {
      this.inFlight.set(cacheKey, { promise: pending, ...(cwdTag ? { cwdTag } : {}) })
    }
    return pending
  }
  readStamp(t: CodexFreshnessProbeTarget): Promise<string | null> {
    const bare = !/[\\/]/.test(t.command)
    const cwd =
      bare || !isAbsolute(t.command) || t.prefixArgs.some((a) => !isAbsolute(a)) ? t.cwd : ''
    const pathEnv = bare ? (t.env.PATH ?? t.env.Path ?? '') : ''
    return this.run(
      t.command,
      ['stamp', t.scopeKey, cwd, pathEnv],
      () => STAMP_CACHE_TTL_MS,
      false,
      () => agentExecutableStamp(t)
    )
  }
  async readVersion(
    t: CodexFreshnessProbeTarget,
    epoch: number,
    bypass = false
  ): Promise<string | null> {
    if (!t.command) {
      return null
    }
    const cwdSensitive = await this.staticExecutables.isCwdSensitive(t)
    const parts: unknown[] = ['version', t.scopeKey, t.stamp ?? '', epoch]
    if (cwdSensitive) {
      const envEntries = Object.entries(t.env)
        .filter(([k, v]) => v !== undefined && !IGNORED_VERSION_ENV_KEY.test(k))
        .sort(([a], [b]) => a.localeCompare(b))
      parts.push(t.cwd, createHash('sha256').update(JSON.stringify(envEntries)).digest('hex'))
    }
    // Scope + stamp + epoch uniquely identify a static executable's version until cache clear.
    const ttlFor = (v: string | null): number =>
      v !== null && !cwdSensitive && t.stamp ? Number.POSITIVE_INFINITY : VERSION_CACHE_TTL_MS
    const cwdTag =
      cwdSensitive && t.cwd ? JSON.stringify([t.scopeKey, normalizeCodexPath(t.cwd)]) : undefined
    return this.run(
      t.command,
      parts,
      ttlFor,
      bypass,
      async () => {
        const release = await versionProbeGate.acquire(0)
        try {
          return (await this.probeVersion({ ...t, program: t.command })).version
        } finally {
          release()
        }
      },
      cwdTag
    )
  }
}
