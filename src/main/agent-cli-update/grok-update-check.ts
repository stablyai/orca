// The release Grok's own update would install here, as Grok's update check names it.

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { statWithoutArchiveLock } from '../filesystem/asar-transparent-fs'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  createAgentCliCachedLookup,
  type AgentCliCachedLookup,
  type AgentCliLookupResult
} from './agent-cli-cached-lookup'
import { grokConfigLocations } from './grok-unified-release'

type Env = Readonly<Record<string, string | undefined>>

// Grok tries each of its feeds in turn before it answers: 67 s where the first one never replied.
const GROK_CHECK_MAX_MS = 2 * 60_000
const MAX_STAMPED_CONFIG_BYTES = 256 * 1024
const GROK_CHECK_ENV = /^(?:GROK_|XAI_(?:UPDATE|CLI)_|NPM_CONFIG_(?:REGISTRY|USERCONFIG)$)/i

function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

async function stampConfigFile(path: string): Promise<string> {
  try {
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      if (stats.size > MAX_STAMPED_CONFIG_BYTES) {
        return `stat:${stats.ino}:${stats.size}:${stats.ctimeMs}:${stats.mtimeMs}`
      }
      const bytes = await readLocalFileBounded(handle, MAX_STAMPED_CONFIG_BYTES, stats.size)
      return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    } catch {
      return `stat:${stats.ino}:${stats.size}:${stats.ctimeMs}:${stats.mtimeMs}`
    } finally {
      await handle.close().catch(() => undefined)
    }
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'missing'
    }
    const info = await statWithoutArchiveLock(windowsFsPath(path)).catch(() => null)
    return info
      ? `stat:${info.ino}:${info.size}:${info.ctimeMs}:${info.mtimeMs}`
      : `err:${code ?? 'unknown'}`
  }
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function grokCheckEnvStamp(env: Env, platform: NodeJS.Platform): [string, string][] {
  // Match CreateProcess ASCII key sorting on Windows so duplicate-case aliases resolve identically.
  const matched = Object.entries(env)
    .filter(
      (entry): entry is [string, string] => entry[1] !== undefined && GROK_CHECK_ENV.test(entry[0])
    )
    .sort(([a], [b]) => compareAscii(a, b))
  if (platform !== 'win32') {
    return matched
  }
  const entries = new Map<string, string>()
  for (const [key, value] of matched) {
    const normalized = key.toUpperCase()
    if (!entries.has(normalized)) {
      entries.set(normalized, value)
    }
  }
  return [...entries.entries()].sort(([a], [b]) => compareAscii(a, b))
}

async function grokConfigStamp(
  env: Env | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  const effectiveEnv = env ?? process.env
  const { grokHome, requirementFiles, managedFiles, userConfigFile } = grokConfigLocations(
    effectiveEnv,
    platform
  )
  const files = [...new Set([...requirementFiles, ...managedFiles, userConfigFile])]
  const fileStamps = await Promise.all(
    files.map(async (path): Promise<[string, string]> => [path, await stampConfigFile(path)])
  )
  return JSON.stringify([grokHome, grokCheckEnvStamp(effectiveEnv, platform), fileStamps])
}

function checkAnswer(stdout: string): { latestVersion?: unknown; error?: unknown } | null {
  for (const line of stdout.split(/\r?\n/).toReversed()) {
    const text = line.trim()
    if (text.startsWith('{')) {
      try {
        return JSON.parse(text)
      } catch {
        // Not the answer line.
      }
    }
  }
  return null
}

/**
 * Asks the installed Grok, in the environment its update runs in. Grok picks the feed from how it
 * was installed and its channel, mirror and version settings, so no copy of those rules can drift.
 */
async function grokUpdateCheckVersion(program: string, env: Env | undefined): Promise<string> {
  const result = await runProcess(
    {
      program,
      args: ['update', '--check', '--json'],
      cwd: homedir(),
      env: { ...(env ?? process.env), ...BACKGROUND_PROBE_NO_INSTALL_ENV },
      timeoutMs: GROK_CHECK_MAX_MS,
      maxOutputBytes: 64 * 1024,
      terminationBarrier: true
    },
    // The answer is the last line.
    'tail'
  )
  const answer = checkAnswer(result.stdout)
  const latest = answer?.latestVersion
  if (typeof latest === 'string' && isValidAppVersion(latest)) {
    return latest
  }
  const said = (
    typeof answer?.error === 'string' ? answer.error : `${result.stderr}\n${result.stdout}`
  )
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 300)
  throw new Error(
    said || (result.timedOut ? 'the check timed out' : `the check exited ${result.code}`)
  )
}

type GrokCheck = {
  installed: string
  configStamp: string
  seq: number
  env: Env | undefined
  lookup: AgentCliCachedLookup<string>
  asking: boolean
  /** A check already stopped waiting for the answer being asked for. */
  outwaited: boolean
}

// One per Grok found: a new build or changed channel/config replaces the previous answer.
const checks = new Map<string, GrokCheck>()
let stampSeq = 0

export function invalidateGrokUpdateChecks(): void {
  for (const check of checks.values()) {
    check.lookup.invalidate()
  }
}

/** Asked at most hourly. `afterUpdate` takes only an answer asked for since: one from before can fail a good update. */
export async function grokUpdateCheckRelease(
  source: { program: string; installed: string; env?: Env },
  afterUpdate: boolean,
  waitMs: number
): Promise<AgentCliLookupResult<string>> {
  const requestSeq = ++stampSeq
  const configStamp = await grokConfigStamp(source.env)
  const existing = checks.get(source.program)
  const matches =
    existing !== undefined &&
    existing.installed === source.installed &&
    existing.configStamp === configStamp
  let asked: GrokCheck
  // Keep a newer observation when an earlier async config stamp finishes after it.
  if (existing && (matches || existing.seq > requestSeq)) {
    asked = existing
    if (matches && requestSeq >= existing.seq) {
      existing.seq = requestSeq
      asked.env = source.env
    }
  } else {
    const created: GrokCheck = {
      installed: source.installed,
      configStamp,
      seq: requestSeq,
      env: source.env,
      asking: false,
      outwaited: false,
      lookup: createAgentCliCachedLookup(`Grok update check ${source.program}`, () => {
        created.asking = true
        return grokUpdateCheckVersion(source.program, created.env).finally(() => {
          created.asking = false
          created.outwaited = false
        })
      })
    }
    asked = created
    checks.set(source.program, created)
  }
  if (afterUpdate) {
    asked.lookup.invalidate()
  } else if (asked.outwaited) {
    return { value: asked.lookup.last(), fresh: false }
  }
  // Grok can take a minute to give up on a feed: this check moves on and a later one reads the answer.
  const answer = await waitForPromiseWithSignal(
    asked.lookup.withFreshness(),
    AbortSignal.timeout(waitMs)
  ).catch(() => {
    asked.outwaited = asked.asking
    return { value: asked.lookup.last(), fresh: false }
  })
  return afterUpdate && !answer.fresh ? { value: null, fresh: false } : answer
}
