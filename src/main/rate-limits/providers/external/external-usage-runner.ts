import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS,
  type ExternalUsageAccountLookupHint,
  type ExternalUsageCommandConfig,
  type ExternalUsageOutputFormat,
  type ExternalUsageProvider,
  type ExternalUsageTestResult
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseAiUsagebarExternalUsage } from './external-usage-ai-usagebar-adapter'
import { parseOrcaV1ExternalUsage } from './external-usage-orca-v1-parser'
import {
  matchExternalUsageEntry,
  toExternalAccountsPreview,
  toProviderRateLimitsFromExternal,
  type ExternalUsageSnapshot,
  type NormalizedExternalUsageEntry
} from './external-usage-types'

const EXEC_TIMEOUT_MS = 15_000
const EXEC_MAX_BUFFER_BYTES = 2 * 1024 * 1024
const FAILURE_TTL_MS = 30_000

type CachedEntry = {
  snapshot: ExternalUsageSnapshot | null
  error: string | null
  expiresAt: number
}

const snapshotCache = new Map<string, CachedEntry>()
const inFlightCache = new Map<
  string,
  Promise<{ snapshot: ExternalUsageSnapshot | null; error: string | null }>
>()

export function clearExternalUsageCacheForTests(): void {
  snapshotCache.clear()
  inFlightCache.clear()
}

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function resolveExternalUsageBinary(command: string): string | null {
  const trimmed = command.trim()
  if (!trimmed) {
    return null
  }
  if (isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return isRegularFile(trimmed) ? trimmed : null
  }
  const names =
    process.platform === 'win32' && !trimmed.toLowerCase().endsWith('.exe')
      ? [`${trimmed}.exe`, trimmed]
      : [trimmed]
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const cleanDir = dir.trim()
    if (!cleanDir) {
      continue
    }
    for (const name of names) {
      const candidate = join(cleanDir, name)
      if (isRegularFile(candidate)) {
        return candidate
      }
    }
  }
  const home = homedir()
  const fallbackDirs =
    process.platform === 'win32'
      ? [join(home, 'scoop', 'shims'), join(home, '.cargo', 'bin')]
      : [
          join(home, '.local', 'bin'),
          join(home, '.cargo', 'bin'),
          '/usr/local/bin',
          '/opt/homebrew/bin'
        ]
  for (const dir of fallbackDirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isRegularFile(candidate)) {
        return candidate
      }
    }
  }
  return null
}

export function parseExternalUsagePayload(
  rawJson: string,
  format: ExternalUsageOutputFormat = 'orca-v1'
): NormalizedExternalUsageEntry[] {
  return format === 'ai-usagebar'
    ? parseAiUsagebarExternalUsage(rawJson)
    : parseOrcaV1ExternalUsage(rawJson)
}

function cacheKey(config: ExternalUsageCommandConfig): string {
  return JSON.stringify([config.command.trim(), config.args ?? [], config.format ?? 'orca-v1'])
}

async function execCommand(
  binary: string,
  args: readonly string[],
  format: ExternalUsageOutputFormat,
  signal?: AbortSignal
): Promise<{ snapshot: ExternalUsageSnapshot | null; error: string | null }> {
  try {
    const result = await runProcess({
      program: binary,
      args,
      timeoutMs: EXEC_TIMEOUT_MS,
      maxOutputBytes: EXEC_MAX_BUFFER_BYTES,
      signal
    })
    if (result.timedOut) {
      return { snapshot: null, error: `External command timed out after ${EXEC_TIMEOUT_MS}ms.` }
    }
    if (result.code !== 0) {
      const stderrText = result.stderr.trim()
      return {
        snapshot: null,
        error: stderrText || `External command exited with code ${result.code ?? 'unknown'}.`
      }
    }
    if (!result.stdout.trim()) {
      return { snapshot: null, error: 'External command produced empty output.' }
    }
    const entries = parseExternalUsagePayload(result.stdout, format)
    return { snapshot: { entries, fetchedAtMs: Date.now() }, error: null }
  } catch (error) {
    return {
      snapshot: null,
      error: error instanceof Error ? error.message : 'Failed to run external command.'
    }
  }
}

export async function readExternalUsageSnapshot(
  config: ExternalUsageCommandConfig,
  options?: { force?: boolean; signal?: AbortSignal }
): Promise<{ snapshot: ExternalUsageSnapshot | null; error: string | null }> {
  const key = cacheKey(config)
  const now = Date.now()
  if (!options?.force) {
    const cached = snapshotCache.get(key)
    if (cached && cached.expiresAt > now) {
      return { snapshot: cached.snapshot, error: cached.error }
    }
  }
  const existing = inFlightCache.get(key)
  if (existing) {
    return existing
  }
  const binary = resolveExternalUsageBinary(config.command)
  if (!binary) {
    const missing = { snapshot: null, error: `Command not found: ${config.command}` }
    snapshotCache.set(key, { ...missing, expiresAt: now + FAILURE_TTL_MS })
    return missing
  }
  const format = config.format ?? 'orca-v1'
  const ttlMs = (config.cacheTtlSeconds ?? DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS) * 1000
  const run = execCommand(binary, config.args ?? [], format, options?.signal).then((result) => {
    snapshotCache.set(key, {
      ...result,
      expiresAt: Date.now() + (result.snapshot ? ttlMs : FAILURE_TTL_MS)
    })
    return result
  })
  inFlightCache.set(key, run)
  try {
    return await run
  } finally {
    if (inFlightCache.get(key) === run) {
      inFlightCache.delete(key)
    }
  }
}

export async function readExternalProviderUsage(
  config: ExternalUsageCommandConfig,
  provider: ExternalUsageProvider,
  hint: ExternalUsageAccountLookupHint,
  provenance: string,
  options?: { force?: boolean; signal?: AbortSignal }
): Promise<ProviderRateLimits | null> {
  const { snapshot } = await readExternalUsageSnapshot(config, options)
  if (!snapshot) {
    return null
  }
  const providerEntries = snapshot.entries.filter((e) => e.provider === provider)
  const matched = matchExternalUsageEntry(providerEntries, hint, config.accountSelector)
  return matched ? toProviderRateLimitsFromExternal(matched, hint, provenance) : null
}

export async function readExternalAntigravityEntries(
  config: ExternalUsageCommandConfig,
  options?: { force?: boolean; signal?: AbortSignal }
): Promise<NormalizedExternalUsageEntry[] | null> {
  const { snapshot } = await readExternalUsageSnapshot(config, options)
  return snapshot ? snapshot.entries.filter((e) => e.provider === 'antigravity') : null
}

export async function testExternalUsageCommand(
  provider: ExternalUsageProvider,
  config: ExternalUsageCommandConfig,
  hint: ExternalUsageAccountLookupHint = { accountId: null }
): Promise<ExternalUsageTestResult> {
  const startedAt = Date.now()
  const { snapshot, error } = await readExternalUsageSnapshot(config, { force: true })
  const durationMs = Date.now() - startedAt
  if (!snapshot) {
    return {
      ok: false,
      error: error ?? 'Failed to read external usage command.',
      durationMs,
      entryCount: 0,
      matchedReading: null,
      accountsPreview: []
    }
  }
  const providerEntries = snapshot.entries.filter((e) => e.provider === provider)
  const matched = matchExternalUsageEntry(providerEntries, hint, config.accountSelector)
  return {
    ok: true,
    error: null,
    durationMs,
    entryCount: providerEntries.length,
    matchedReading: matched
      ? toProviderRateLimitsFromExternal(matched, hint, 'external-test')
      : null,
    accountsPreview: toExternalAccountsPreview(providerEntries)
  }
}
