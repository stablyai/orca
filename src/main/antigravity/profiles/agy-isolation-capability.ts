import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { ANTIGRAVITY_PROBE_ENV } from '../../rate-limits/providers/antigravity/antigravity-usage-command'
import * as agyBin from './agy-isolation-binary'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as APP_DIR } from './antigravity-profile-paths'

export { parseAgyVersionOutput } from './agy-isolation-binary'

export const AGY_ISOLATION_MINIMUM_VERSION = '1.5.16'
export const AGY_UNIFIED_ISOLATION_MINIMUM_VERSION = '1.5.30'
export const AGY_PROBE_TRANSIENT_FAILURE_TTL_MS = 15_000

export type AgyIsolationCapability = {
  status: 'supported' | 'unsupported-version' | 'unsupported-flag' | 'missing-binary'
  binaryPath: string | null
  version: string | null
  supportsUnified: boolean
  minimumVersion?: string
}
export type AgyProbeRunner = (spec: ProcessSpec) => Promise<ProcessResult>

type CacheMode = 'permanent' | 'backoff' | 'none'
type Outcome = { result: AgyIsolationCapability; cacheMode: CacheMode }
type CacheEntry = {
  identity: string
  promise: Promise<AgyIsolationCapability>
  expiresAt: number | null
}

const cache = new Map<string, CacheEntry>()
export const clearAgyIsolationCapabilityCache = (): void => cache.clear()

const cap = (
  status: AgyIsolationCapability['status'],
  binaryPath: string | null,
  version: string | null,
  supportsUnified = false
): AgyIsolationCapability => ({
  status,
  binaryPath,
  version,
  supportsUnified,
  ...(status === 'unsupported-version' ? { minimumVersion: AGY_ISOLATION_MINIMUM_VERSION } : {})
})

function awaitWithSignal(
  promise: Promise<AgyIsolationCapability>,
  signal: AbortSignal | undefined,
  abortedResult: AgyIsolationCapability
): Promise<AgyIsolationCapability> {
  if (!signal || signal.aborted) {
    return signal ? Promise.resolve(abortedResult) : promise
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(abortedResult)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => (signal.removeEventListener('abort', onAbort), resolve(v)),
      (e: unknown) => (signal.removeEventListener('abort', onAbort), reject(e))
    )
  })
}

function buildProbeEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  dir: string
): Record<string, string> {
  const home = join(dir, 'home')
  const out: Record<string, string> = {
    ...ANTIGRAVITY_PROBE_ENV,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(dir, 'cfg'),
    XDG_DATA_HOME: join(dir, 'data'),
    DBUS_SESSION_BUS_ADDRESS: 'none:',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
  }
  for (const k of platform === 'win32' ? ['PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC'] : ['PATH']) {
    const v = readEnvironmentVariable(env, k, platform)
    if (v) {
      out[k] = v
    }
  }
  return out
}

/** Fail-closed probe for `agy >= 1.5.16`, `--gemini_dir`, and `acp --gemini-dir` support. */
export async function probeAgyIsolationCapability(options: {
  command: string
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  signal?: AbortSignal
  runProbe?: AgyProbeRunner
  bypassCache?: boolean
  createTempDir?: () => Promise<string>
  now?: () => number
}): Promise<AgyIsolationCapability> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const resolved = await agyBin.resolveAndFingerprintAgyBinary(options.command, env, platform)
  if (!resolved) {
    return cap('missing-binary', null, null)
  }
  const key = resolved.binaryPath
  const abortedResult = cap('unsupported-flag', key, null)
  if (options.signal?.aborted) {
    return abortedResult
  }
  const useCache = !options.bypassCache && !options.runProbe
  const cached = useCache ? cache.get(key) : undefined
  if (
    cached?.identity === resolved.identity &&
    (cached.expiresAt === null || now() < cached.expiresAt)
  ) {
    return awaitWithSignal(cached.promise, options.signal, abortedResult)
  }
  const runner: AgyProbeRunner = options.runProbe ?? runProcess
  // Never bind one caller's AbortSignal to a shared cached probe.
  const probeSignal = useCache ? undefined : options.signal
  const perm: CacheMode = resolved.cacheable ? 'permanent' : 'none'
  const isAtLeast = (ver: string, min: string) => compareAppVersions(ver, min) >= 0
  const done = (
    status: AgyIsolationCapability['status'],
    ver: string | null,
    unified = false,
    cacheMode: CacheMode = perm
  ): Outcome => ({ result: cap(status, key, ver, unified), cacheMode })

  const promise = (async (): Promise<Outcome> => {
    const dir = await (options.createTempDir?.() ?? fs.mkdtemp(join(tmpdir(), 'orca-agy-cap-')))
    try {
      const [probeEnv, profileDir] = [buildProbeEnv(env, platform, dir), join(dir, 'profile')]
      const run = async (
        args: string[],
        version: string | null
      ): Promise<ProcessResult | Outcome> => {
        const res = await runner({
          program: key,
          args,
          cwd: dir,
          env: probeEnv,
          timeoutMs: 5_000,
          maxOutputBytes: agyBin.MAX_PROBE_OUTPUT_BYTES,
          terminationBarrier: true,
          signal: probeSignal
        }).catch((e: unknown) =>
          e instanceof Error && 'code' in e && e.code === 'ENOENT' ? ('enoent' as const) : null
        )
        if (res === 'enoent') {
          return { result: cap('missing-binary', null, null), cacheMode: 'none' }
        }
        return !res || res.timedOut || res.signal || probeSignal?.aborted
          ? done('unsupported-flag', version, false, probeSignal?.aborted ? 'none' : 'backoff')
          : res
      }
      const flagged = await run(
        ['--gemini_dir', profileDir, '--app_data_dir', APP_DIR, '--version'],
        null
      )
      if ('result' in flagged) {
        return flagged
      }
      if (flagged.code === 0) {
        const ver = agyBin.parseAgyVersionRun(flagged)
        if (!ver || !isAtLeast(ver, AGY_ISOLATION_MINIMUM_VERSION)) {
          return done('unsupported-version', ver)
        }
        const acp = await run(
          ['acp', '--gemini-dir', profileDir, '--app-data-dir', APP_DIR, '--help'],
          ver
        )
        if ('result' in acp) {
          return acp
        }
        const okAcp = acp.code === 0 && agyBin.hasAcpIsolationFlags(acp)
        return done(
          okAcp ? 'supported' : 'unsupported-flag',
          ver,
          okAcp && isAtLeast(ver, AGY_UNIFIED_ISOLATION_MINIMUM_VERSION)
        )
      }
      const verRun = await run(['--version'], null)
      if ('result' in verRun) {
        return verRun
      }
      const ver = verRun.code === 0 ? agyBin.parseAgyVersionRun(verRun) : null
      return done(
        ver && !isAtLeast(ver, AGY_ISOLATION_MINIMUM_VERSION)
          ? 'unsupported-version'
          : 'unsupported-flag',
        ver
      )
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })().then(
    ({ result, cacheMode }) => {
      const entry = cache.get(key)
      if (useCache && entry?.promise === promise) {
        if (cacheMode === 'none') {
          cache.delete(key)
        } else if (cacheMode === 'backoff') {
          entry.expiresAt = now() + AGY_PROBE_TRANSIENT_FAILURE_TTL_MS
        }
      }
      return result
    },
    (error: unknown) => {
      if (useCache && cache.get(key)?.promise === promise) {
        cache.delete(key)
      }
      throw error
    }
  )

  if (useCache) {
    if (!cache.has(key) && cache.size >= 32) {
      cache.clear()
    }
    cache.set(key, { identity: resolved.identity, promise, expiresAt: null })
  }
  return useCache ? awaitWithSignal(promise, options.signal, abortedResult) : promise
}
