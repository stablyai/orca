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
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { parseAiUsagebarExternalUsage } from './external-usage-ai-usagebar-adapter'
import { parseOrcaV1ExternalUsage } from './external-usage-orca-v1-parser'
import {
  matchExternalUsageEntry,
  toExternalAccountsPreview,
  toExternalUsageErrorReading,
  toProviderRateLimitsFromExternal,
  type ExternalUsageSnapshot,
  type NormalizedExternalUsageEntry
} from './external-usage-types'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'

const EXEC_TIMEOUT_MS = 15_000
const EXEC_MAX_BUFFER_BYTES = 2 * 1024 * 1024
const FAILURE_TTL_MS = 30_000

export type ExternalUsageSnapshotResult =
  | { snapshot: ExternalUsageSnapshot; error: null }
  | { snapshot: null; error: string }

export type ExternalUsageEntriesRead =
  | { ok: true; entries: NormalizedExternalUsageEntry[] }
  | { ok: false; error: string }

type ExternalUsageReadOptions = { force?: boolean; signal?: AbortSignal }

type SettledExternalUsageRun = { result: ExternalUsageSnapshotResult; settledAtMs: number }

const CANCELLED_READ: ExternalUsageSnapshotResult = {
  snapshot: null,
  error: 'External usage read was cancelled.'
}

const settledRuns = new Map<string, SettledExternalUsageRun>()
const inFlightRuns = new Map<string, Promise<ExternalUsageSnapshotResult>>()

export function clearExternalUsageCacheForTests(): void {
  settledRuns.clear()
  inFlightRuns.clear()
}

// Desktop launches (Finder, Start menu) often get a minimal PATH that omits per-user tool dirs.
function userToolDirs(): string[] {
  const home = homedir()
  return process.platform === 'win32'
    ? [join(home, 'scoop', 'shims'), join(home, '.cargo', 'bin')]
    : [
        join(home, '.local', 'bin'),
        join(home, '.cargo', 'bin'),
        '/usr/local/bin',
        '/opt/homebrew/bin'
      ]
}

/** Absolute path of an executable command (PATH first, then per-user tool dirs), or null. */
export async function resolveExternalUsageBinary(command: string): Promise<string | null> {
  const trimmed = command.trim()
  if (!trimmed) {
    return null
  }
  const onPath = await resolveCommandOnLocalPath(trimmed)
  if (onPath || isAbsolute(trimmed)) {
    return onPath
  }
  return resolveCommandOnLocalPath(trimmed, {
    env: { ...process.env, PATH: userToolDirs().join(delimiter) }
  })
}

export function parseExternalUsagePayload(
  rawJson: string,
  format: ExternalUsageOutputFormat = 'orca-v1'
): NormalizedExternalUsageEntry[] {
  return format === 'ai-usagebar'
    ? parseAiUsagebarExternalUsage(rawJson)
    : parseOrcaV1ExternalUsage(rawJson)
}

/** Identifies one command invocation; sources that run the same command share its output. */
export function externalUsageCommandKey(config: ExternalUsageCommandConfig): string {
  return JSON.stringify([config.command.trim(), config.args ?? [], config.format ?? 'orca-v1'])
}

function withSnapshotTimestamps(
  entries: readonly NormalizedExternalUsageEntry[],
  fetchedAtMs: number
): NormalizedExternalUsageEntry[] {
  // Why once here: re-stamping on each cached read would make old output look newer than live data.
  return entries.map((entry) => (entry.fetchedAtMs === null ? { ...entry, fetchedAtMs } : entry))
}

async function execCommand(
  binary: string,
  args: readonly string[],
  format: ExternalUsageOutputFormat
): Promise<ExternalUsageSnapshotResult> {
  try {
    const result = await runProcess({
      program: binary,
      args,
      timeoutMs: EXEC_TIMEOUT_MS,
      maxOutputBytes: EXEC_MAX_BUFFER_BYTES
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
    const fetchedAtMs = Date.now()
    const entries = withSnapshotTimestamps(
      parseExternalUsagePayload(result.stdout, format),
      fetchedAtMs
    )
    return { snapshot: { entries, fetchedAtMs }, error: null }
  } catch (error) {
    return {
      snapshot: null,
      error:
        error instanceof Error ? error.message : `Failed to run external command: ${String(error)}`
    }
  }
}

async function runExternalUsageCommand(
  config: ExternalUsageCommandConfig
): Promise<ExternalUsageSnapshotResult> {
  const binary = await resolveExternalUsageBinary(config.command)
  if (!binary) {
    return { snapshot: null, error: `Command not found: ${config.command}` }
  }
  return execCommand(binary, config.args ?? [], config.format ?? 'orca-v1')
}

// Why no caller signal: callers with independent signals share this run; its timeout bounds an orphan.
function startSharedRun(
  key: string,
  config: ExternalUsageCommandConfig
): Promise<ExternalUsageSnapshotResult> {
  const run = runExternalUsageCommand(config).then((result) => {
    settledRuns.set(key, { result, settledAtMs: Date.now() })
    if (inFlightRuns.get(key) === run) {
      inFlightRuns.delete(key)
    }
    return result
  })
  inFlightRuns.set(key, run)
  return run
}

function isFreshForCaller(settled: SettledExternalUsageRun, ttlMs: number, now: number): boolean {
  const maxAgeMs = settled.result.snapshot ? ttlMs : Math.min(ttlMs, FAILURE_TTL_MS)
  return now - settled.settledAtMs < maxAgeMs
}

async function waitForSharedRun(
  run: Promise<ExternalUsageSnapshotResult>,
  signal: AbortSignal | undefined
): Promise<ExternalUsageSnapshotResult> {
  try {
    return await waitForPromiseWithSignal(run, signal)
  } catch (error) {
    if (isAbortSignalReason(signal, error)) {
      return CANCELLED_READ
    }
    throw error
  }
}

/** Reads the command's output, reusing a run younger than this caller's TTL; cancelling only stops waiting. */
export function readExternalUsageSnapshot(
  config: ExternalUsageCommandConfig,
  options?: ExternalUsageReadOptions
): Promise<ExternalUsageSnapshotResult> {
  const key = externalUsageCommandKey(config)
  const ttlMs = (config.cacheTtlSeconds ?? DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS) * 1000
  const settled = settledRuns.get(key)
  if (!options?.force && settled && isFreshForCaller(settled, ttlMs, Date.now())) {
    return Promise.resolve(settled.result)
  }
  const run = inFlightRuns.get(key) ?? startSharedRun(key, config)
  return waitForSharedRun(run, options?.signal)
}

function describeExternalAccount(hint: ExternalUsageAccountLookupHint): string {
  return hint.displayName || hint.email || hint.accountId || 'the system default account'
}

/** Always returns a reading: command failures and unmatched accounts become attributed errors. */
export async function readExternalProviderUsage(
  config: ExternalUsageCommandConfig,
  provider: ExternalUsageProvider,
  hint: ExternalUsageAccountLookupHint,
  provenance: string,
  options?: ExternalUsageReadOptions
): Promise<ProviderRateLimits> {
  const { snapshot, error } = await readExternalUsageSnapshot(config, options)
  if (!snapshot) {
    return toExternalUsageErrorReading(provider, error, hint, provenance, Date.now())
  }
  const providerEntries = snapshot.entries.filter((e) => e.provider === provider)
  const matched = matchExternalUsageEntry(providerEntries, hint, config.accountSelector)
  if (!matched) {
    const message = `External usage command returned no ${provider} entry for ${describeExternalAccount(hint)}.`
    return toExternalUsageErrorReading(provider, message, hint, provenance, snapshot.fetchedAtMs)
  }
  return toProviderRateLimitsFromExternal(matched, hint, provenance)
}

export async function readExternalAntigravityEntries(
  config: ExternalUsageCommandConfig,
  options?: ExternalUsageReadOptions
): Promise<ExternalUsageEntriesRead> {
  const { snapshot, error } = await readExternalUsageSnapshot(config, options)
  return snapshot
    ? { ok: true, entries: snapshot.entries.filter((e) => e.provider === 'antigravity') }
    : { ok: false, error }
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
      error,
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
