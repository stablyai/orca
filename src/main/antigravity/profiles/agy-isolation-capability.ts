import { privateAgyEnvironment } from './agy-private-environment'
import { runProcess } from '@orca/process-host'
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hasReachedAppVersion,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_VERSION_TIMEOUT_MS
} from '../../rate-limits/providers/antigravity/antigravity-usage-command'
import { PromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { isNativeExecutable, resolveAgyBinary } from './agy-isolation-binary'
import { AGY_ISOLATION_MINIMUM_VERSION } from './agy-isolation-errors'
import { assertOutsideGemini } from './antigravity-profile-paths'

const APP_DIR = 'probe-app-data'
const CACHE_TTL_MS = 60_000

export { AGY_ISOLATION_MINIMUM_VERSION }

export type AgyIsolationCapability =
  | { status: 'supported'; binaryPath: string; version: string; supportsUnified: boolean }
  | { status: 'unsupported-version'; version: string }
  | { status: 'unsupported-wrapper' | 'unsupported-flag' | 'missing-binary' }
  | { status: 'probe-failed' | 'aborted' | 'timeout' | 'binary-changed' }

type Supported = Extract<AgyIsolationCapability, { status: 'supported' }>
const cache = new Map<string, { result: Supported; expiresAt: number }>()

async function probe(
  binaryPath: string,
  dir: string,
  signal?: AbortSignal
): Promise<AgyIsolationCapability> {
  const windowsEnv =
    process.platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir }
      : {}
  const run = async (args: string[]) => {
    signal?.throwIfAborted()
    const result = await runProcess({
      program: binaryPath,
      args,
      cwd: dir,
      env: {
        ...ANTIGRAVITY_PROBE_ENV,
        ...privateAgyEnvironment(dir),
        HOME: dir,
        USERPROFILE: dir,
        ...windowsEnv
      },
      timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS,
      maxOutputBytes: 16 * 1024,
      terminationBarrier: true,
      signal
    })
    signal?.throwIfAborted()
    if (result.timedOut) {
      return { status: 'timeout' } as const
    }
    if (result.signal || result.outputTruncated) {
      return { status: 'probe-failed' } as const
    }
    if (result.code !== 0) {
      return { status: 'unsupported-flag' } as const
    }
    return [result.stdout, result.stderr].join('\n').trim()
  }

  const versionOutput = await run(['--gemini_dir', dir, '--app_data_dir', APP_DIR, '--version'])
  if (typeof versionOutput !== 'string') {
    return versionOutput
  }
  const version = versionOutput.replace(/^(?:agy +)?v?/i, '')
  if (
    !/^\d/.test(version) ||
    version.trim() !== version ||
    !isValidAppVersion(version) ||
    /(?:^|\.)0\d/.test(version.split(/[+-]/)[0]!)
  ) {
    return { status: 'probe-failed' }
  }
  if (!hasReachedAppVersion(version, AGY_ISOLATION_MINIMUM_VERSION)) {
    return { status: 'unsupported-version', version }
  }
  const acp = (target: string) => ['acp', '--gemini-dir', target, '--app-data-dir', APP_DIR]
  const help = await run([...acp(dir), '--help'])
  if (typeof help !== 'string') {
    return help
  }
  if (!/^\s*--gemini-dir(?:\s|=|$)/m.test(help) || !/^\s*--app-data-dir(?:\s|=|$)/m.test(help)) {
    return { status: 'unsupported-flag' }
  }
  for (const match of help.matchAll(/\b(?:agy\s+|version[: ]+)v?([\w.+-]+\.\d+\.\d+[\w.+-]*)/gi)) {
    if (match[1] !== version) {
      return { status: 'probe-failed' }
    }
  }
  // ACP initializes the requested directory on EOF. An empty conversation listing may write nothing.
  const startupDir = await mkdtemp(join(dir, 'startup-'))
  const startup = await run(acp(startupDir))
  if (typeof startup !== 'string') {
    return startup
  }
  const appDir = join(startupDir, APP_DIR)
  if (!(await lstat(appDir).catch(() => null))?.isDirectory() || !(await readdir(appDir)).length) {
    return { status: 'unsupported-flag' }
  }
  return {
    status: 'supported',
    binaryPath,
    version,
    supportsUnified: hasReachedAppVersion(version, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
  }
}

async function coldProbe(binaryPath: string, signal: AbortSignal): Promise<AgyIsolationCapability> {
  if (!(await isNativeExecutable(binaryPath))) {
    return { status: 'unsupported-wrapper' }
  }
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-cap-'))
  try {
    await assertOutsideGemini(dir)
    return await probe(binaryPath, dir, signal)
  } finally {
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: process.platform === 'win32' ? 6 : 0,
      retryDelay: 100
    })
  }
}

type PendingProbe = {
  controller: AbortController
  waiters: PromiseSettlementWaiters<AgyIsolationCapability>
  callers: number
}
const pending = new Map<string, PendingProbe>()

function acquireProbe(binaryPath: string, generation: string) {
  let entry = pending.get(generation)
  if (!entry) {
    const controller = new AbortController()
    const waiters = new PromiseSettlementWaiters(coldProbe(binaryPath, controller.signal))
    entry = { controller, waiters, callers: 0 }
    pending.set(generation, entry)
  }
  entry.callers++
  return entry
}

export async function probeAgyIsolationCapability({
  command,
  expectedGeneration,
  pathEnv = process.env.PATH ?? '',
  userHome,
  signal
}: {
  command: string
  expectedGeneration?: string
  pathEnv?: string
  userHome?: string
  signal?: AbortSignal
}): Promise<AgyIsolationCapability> {
  try {
    signal?.throwIfAborted()
    const binary = await resolveAgyBinary(command, pathEnv, signal)
    signal?.throwIfAborted()
    if (!binary) {
      return { status: 'missing-binary' }
    }
    const { binaryPath, generation, cacheable } = binary
    if (expectedGeneration !== undefined && generation !== expectedGeneration) {
      return { status: 'binary-changed' }
    }
    const cached = cacheable && cache.get(generation)
    if (cached) {
      if (performance.now() < cached.expiresAt) {
        return cached.result
      }
      cache.delete(generation)
    }
    await assertOutsideGemini(join(tmpdir(), 'orca-agy-cap-'), userHome)
    const entry = acquireProbe(binaryPath, generation)
    const { controller, waiters } = entry
    try {
      const result = await waiters.wait({ signal })
      signal?.throwIfAborted()
      if ((await resolveAgyBinary(command, pathEnv, signal))?.generation !== generation) {
        return { status: 'binary-changed' }
      }
      signal?.throwIfAborted()
      if (cacheable && result.status === 'supported' && !cache.has(generation)) {
        if (cache.size >= 32) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) {
            cache.delete(oldest)
          }
        }
        cache.set(generation, { result, expiresAt: performance.now() + CACHE_TTL_MS })
      }
      return result
    } finally {
      entry.callers--
      if (entry.callers === 0) {
        pending.delete(generation)
        if (signal?.aborted) {
          controller.abort()
          await waiters.promise
        }
      }
    }
  } catch {
    return { status: signal?.aborted ? 'aborted' : 'probe-failed' }
  }
}
