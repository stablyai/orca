import { runProcess } from '@orca/process-host'
import { mkdtemp, rm } from 'node:fs/promises'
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
import { isNativeExecutable, resolveAgyBinary } from './agy-isolation-binary'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as APP_DIR } from './antigravity-profile-paths'

export const AGY_ISOLATION_MINIMUM_VERSION = '1.5.16'

export type AgyIsolationCapability =
  | { status: 'supported'; binaryPath: string; version: string; supportsUnified: boolean }
  | { status: 'unsupported-version'; version: string }
  | { status: 'unsupported-wrapper' | 'unsupported-flag' | 'missing-binary' }
  | { status: 'probe-failed' | 'aborted' | 'timeout' | 'binary-changed' }

const cache = new Map<string, Extract<AgyIsolationCapability, { status: 'supported' }>>()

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
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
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
  const version = versionOutput.replace(/^(?:agy +|v)/i, '')
  if (
    version.trim() !== version ||
    !isValidAppVersion(version) ||
    /(?:^|\.)0\d/.test(version.split(/[+-]/)[0]!)
  ) {
    return { status: 'probe-failed' }
  }
  if (!hasReachedAppVersion(version, AGY_ISOLATION_MINIMUM_VERSION)) {
    return { status: 'unsupported-version', version }
  }
  const help = await run(['acp', '--gemini-dir', dir, '--app-data-dir', APP_DIR, '--help'])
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
  return {
    status: 'supported',
    binaryPath,
    version,
    supportsUnified: hasReachedAppVersion(version, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
  }
}

export async function probeAgyIsolationCapability({
  command,
  pathEnv = process.env.PATH ?? '',
  signal
}: {
  command: string
  pathEnv?: string
  signal?: AbortSignal
}): Promise<AgyIsolationCapability> {
  try {
    signal?.throwIfAborted()
    const binary = await resolveAgyBinary(command, pathEnv, signal)
    signal?.throwIfAborted()
    if (!binary) {
      return { status: 'missing-binary' }
    }
    const { binaryPath, generation } = binary
    const cached = cache.get(generation)
    if (cached) {
      return cached
    }
    if (!(await isNativeExecutable(binaryPath))) {
      return { status: 'unsupported-wrapper' }
    }
    const dir = await mkdtemp(join(tmpdir(), 'orca-agy-cap-'))
    let result
    try {
      result = await probe(binaryPath, dir, signal)
    } finally {
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: process.platform === 'win32' ? 6 : 0,
        retryDelay: 100
      })
    }
    if ((await resolveAgyBinary(command, pathEnv, signal))?.generation !== generation) {
      return { status: 'binary-changed' }
    }
    signal?.throwIfAborted()
    if (result.status === 'supported') {
      if (cache.size >= 32) {
        cache.clear()
      }
      cache.set(generation, result)
    }
    return result
  } catch {
    return { status: signal?.aborted ? 'aborted' : 'probe-failed' }
  }
}
