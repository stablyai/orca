import { runProcess } from '@orca/process-host'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME } from './antigravity-profile-paths'

export const AGY_ISOLATION_MINIMUM_VERSION = '1.5.16'
export const AGY_UNIFIED_ISOLATION_MINIMUM_VERSION = '1.5.30'

export type AgyIsolationCapability = {
  status: 'supported' | 'unsupported-version' | 'unsupported-flag' | 'missing-binary'
  binaryPath: string | null
  version: string | null
  supportsUnified: boolean
  minimumVersion?: string
}
export type AgyProbeRunner = (
  spec: Parameters<typeof runProcess>[0]
) => Promise<
  Pick<Awaited<ReturnType<typeof runProcess>>, 'code' | 'stdout' | 'stderr' | 'timedOut' | 'signal'>
>

const cache = new Map<string, { identity: string; promise: Promise<AgyIsolationCapability> }>()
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

export const parseAgyVersionOutput = (stdout: string): string | null =>
  stdout
    .split(/\r?\n/)
    .map(
      (l) =>
        l
          .trim()
          .replace(/^(?:agy\s+)?v?/i, '')
          .split(/\s+/)[0] ?? ''
    )
    .find(isValidAppVersion) ?? null

async function resolveBinary(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
) {
  const cmd = command.trim()
  const exts =
    platform === 'win32' && !/\.[a-z0-9]+$/i.test(cmd)
      ? (readEnvironmentVariable(env, 'PATHEXT', platform) ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .filter(Boolean)
      : ['']
  const pathSep = platform === 'win32' ? ';' : ':'
  const list = !cmd
    ? []
    : cmd.includes('/') || cmd.includes('\\')
      ? [cmd]
      : (readEnvironmentVariable(env, 'PATH', platform) ?? '')
          .split(pathSep)
          .flatMap((d) => (d ? exts.map((e) => join(d, `${cmd}${e}`)) : []))
  for (const c of list) {
    const info = await fs.stat(c).catch(() => null)
    if (info?.isFile()) {
      return {
        binaryPath: await fs.realpath(c).catch(() => c),
        identity: `${info.size}:${info.mtimeMs}`
      }
    }
  }
  return null
}

function awaitWithSignal(
  promise: Promise<AgyIsolationCapability>,
  signal: AbortSignal | undefined,
  abortedResult: AgyIsolationCapability
): Promise<AgyIsolationCapability> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(abortedResult)
  }
  return new Promise<AgyIsolationCapability>((resolve, reject) => {
    const onAbort = () => resolve(abortedResult)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Fail-closed probe for `agy >= 1.5.16` and `--gemini_dir` support, cached by resolved binary + mtime. */
export async function probeAgyIsolationCapability(options: {
  command: string
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  signal?: AbortSignal
  runProbe?: AgyProbeRunner
  bypassCache?: boolean
  createTempDir?: () => Promise<string>
}): Promise<AgyIsolationCapability> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const resolved = await resolveBinary(options.command, env, platform)
  if (!resolved) {
    return cap('missing-binary', null, null)
  }
  const abortedResult = cap('unsupported-flag', resolved.binaryPath, null)
  if (options.signal?.aborted) {
    return abortedResult
  }
  const key = resolved.binaryPath
  const useCache = !options.bypassCache && !options.runProbe
  if (useCache && cache.get(key)?.identity === resolved.identity) {
    return awaitWithSignal(cache.get(key)!.promise, options.signal, abortedResult)
  }
  const runner: AgyProbeRunner = options.runProbe ?? runProcess
  // Never bind one caller's AbortSignal to a shared cached probe.
  const probeSignal = useCache ? undefined : options.signal
  const promise = (async () => {
    const dir = await (options.createTempDir
      ? options.createTempDir()
      : fs.mkdtemp(join(tmpdir(), 'orca-agy-cap-')))
    try {
      const home = join(dir, 'home')
      const keys = platform === 'win32' ? ['PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC'] : ['PATH']
      const probeEnv: Record<string, string> = {
        ...Object.fromEntries(
          keys.flatMap((k) => {
            const v = readEnvironmentVariable(env, k, platform)
            return v ? [[k, v]] : []
          })
        ),
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(dir, 'cfg'),
        XDG_DATA_HOME: join(dir, 'data'),
        DBUS_SESSION_BUS_ADDRESS: 'none:',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
      }
      const run = (args: string[]) =>
        runner({
          program: resolved.binaryPath,
          args,
          cwd: dir,
          env: probeEnv,
          timeoutMs: 5_000,
          maxOutputBytes: 16 * 1024,
          signal: probeSignal
        })
      const flagged = await run([
        '--gemini_dir',
        join(dir, 'profile'),
        '--app_data_dir',
        ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
        '--version'
      ]).catch((e: unknown) =>
        e instanceof Error && 'code' in e && e.code === 'ENOENT' ? 'enoent' : null
      )
      if (
        flagged === 'enoent' ||
        !flagged ||
        flagged.timedOut ||
        flagged.signal ||
        probeSignal?.aborted
      ) {
        return {
          result: cap(
            flagged === 'enoent' ? 'missing-binary' : 'unsupported-flag',
            flagged === 'enoent' ? null : resolved.binaryPath,
            null
          ),
          cacheable: false
        }
      }
      const verRun = flagged.code === 0 ? flagged : await run(['--version']).catch(() => null)
      const ver =
        verRun?.code === 0 && !verRun.timedOut && !verRun.signal
          ? parseAgyVersionOutput(verRun.stdout)
          : null
      const ok = Boolean(ver && compareAppVersions(ver, AGY_ISOLATION_MINIMUM_VERSION) >= 0)
      return flagged.code === 0 && ok
        ? {
            result: cap(
              'supported',
              resolved.binaryPath,
              ver,
              compareAppVersions(ver!, AGY_UNIFIED_ISOLATION_MINIMUM_VERSION) >= 0
            ),
            cacheable: true
          }
        : flagged.code === 0 || (ver && !ok)
          ? { result: cap('unsupported-version', resolved.binaryPath, ver), cacheable: true }
          : {
              result: cap('unsupported-flag', resolved.binaryPath, ver),
              cacheable: Boolean(verRun && !verRun.timedOut && !verRun.signal)
            }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })().then(
    ({ result, cacheable }) => {
      if (useCache && !cacheable && cache.get(key)?.promise === promise) {
        cache.delete(key)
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
    cache.set(key, { identity: resolved.identity, promise })
  }
  return useCache ? awaitWithSignal(promise, options.signal, abortedResult) : promise
}
