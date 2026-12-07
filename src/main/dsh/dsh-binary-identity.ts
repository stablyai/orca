import { access, constants as fsConstants, readFile, realpath, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withCliRuntimeOnPathAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'

const DEFAULT_PROBE_TIMEOUT_MS = 3_000
const MAX_HELP_OUTPUT_BYTES = 16_384
const MAX_VERSION_OUTPUT_BYTES = 4_096
const MAX_SHIM_READ_BYTES = 8_192
const MAX_PACKAGE_PARENT_HOPS = 3
const MAX_CACHE_ENTRIES = 128

const KNOWN_DSH_INSTALL_PATH_PATTERNS = [
  /\/node_modules\/@deepseek-ai\/dsh(?:\/|$)/i,
  /\/DeepSeek Harness(?:\.app\/Contents)?\/Resources\/runtime\/cli\//i,
  /\/(?:Cellar|opt)\/deepseek-harness(?:\/|$)/i
]

const WINDOWS_SHIM_DSH_PATTERN =
  /(?:node_modules[\\/])?@deepseek-ai[\\/]dsh\b|DeepSeek Harness[\\/]resources[\\/]runtime[\\/]cli/i

const NON_DEEPSEEK_DSH_PATTERN = /\b(?:distributed\s+shell|dancer'?s\s+shell|freesurfer|xcat)\b/i

const EXPLICIT_DEEPSEEK_DSH_PATTERN = /@deepseek-ai\/dsh\b|\bdeepseek[\s-]?harness\b/i

const DSH_HELP_PROFILE_FLAG = /(?:^|[\s[])--profile(?:\s|=|<|\[|\]|,|$)/m

const DSH_HELP_SECONDARY_MARKER =
  /(?:^|[\s[])--patch(?:\s|=|<|\[|\]|,|$)|--dump-(?:default-)?config(?:-schema)?\b|--from-default-profile\b|\bDSH_HOME\b|\bcordis\b|\bdsh\s+plugin\b|\bacp\b/im

const verifiedCache = new Map<string, boolean>()
const inFlightChecks = new Map<string, Promise<boolean>>()

export type DshBinaryIdentityOptions = {
  env?: Readonly<Record<string, string | undefined>>
  signal?: AbortSignal
  timeoutMs?: number
}

export function dshInstallDirectories(input: {
  env: Readonly<Record<string, string | undefined>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  if (process.platform === 'darwin') {
    return [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin',
      join(
        homePath,
        'Applications',
        'DeepSeek Harness.app',
        'Contents',
        'Resources',
        'runtime',
        'cli',
        'bin'
      ),
      join(homePath, '.local', 'bin'),
      '/usr/local/bin'
    ]
  }
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homePath, 'AppData', 'Local')
    const programFiles = env.ProgramFiles?.trim() || 'C:\\Program Files'
    return [
      join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
      join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    ]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

export function isDeepSeekHarnessHelpOutput(output: string): boolean {
  if (NON_DEEPSEEK_DSH_PATTERN.test(output)) {
    return false
  }
  if (EXPLICIT_DEEPSEEK_DSH_PATTERN.test(output)) {
    return true
  }
  return DSH_HELP_PROFILE_FLAG.test(output) && DSH_HELP_SECONDARY_MARKER.test(output)
}

export function isDeepSeekHarnessVersionOutput(output: string): boolean {
  if (NON_DEEPSEEK_DSH_PATTERN.test(output)) {
    return false
  }
  return EXPLICIT_DEEPSEEK_DSH_PATTERN.test(output)
}

/** @internal - tests may reset the identity cache between isolated scenarios. */
export function _resetDshBinaryIdentityCache(): void {
  verifiedCache.clear()
  inFlightChecks.clear()
}

function statFingerprint(stats: Stats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}`
}

function rememberVerdict(key: string, value: boolean): void {
  if (verifiedCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = verifiedCache.keys().next().value
    if (oldest !== undefined) {
      verifiedCache.delete(oldest)
    }
  }
  verifiedCache.set(key, value)
}

async function hasDeepSeekPackageManifest(realPath: string): Promise<boolean> {
  let current = dirname(realPath)
  for (let hop = 0; hop <= MAX_PACKAGE_PARENT_HOPS; hop++) {
    const manifestPath = join(current, 'package.json')
    try {
      const raw = await readFile(manifestPath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'name' in parsed &&
        parsed.name === '@deepseek-ai/dsh'
      ) {
        return true
      }
    } catch {
      // Missing or malformed package.json in this directory; continue walking up.
    }
    const parent = dirname(current)
    if (parent === current || basename(current) === 'node_modules') {
      break
    }
    current = parent
  }
  return false
}

async function matchesKnownDeepSeekLayout(realPath: string, stats: Stats): Promise<boolean> {
  const normalized = realPath.replaceAll('\\', '/')
  if (KNOWN_DSH_INSTALL_PATH_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true
  }
  if (await hasDeepSeekPackageManifest(realPath)) {
    return true
  }
  if (/\.(?:cmd|bat)$/i.test(realPath) && stats.size <= MAX_SHIM_READ_BYTES) {
    const text = await readFile(realPath, 'utf8').catch(() => '')
    if (WINDOWS_SHIM_DSH_PATTERN.test(text)) {
      return true
    }
  }
  return false
}

function buildProbeEnv(env?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = env ? { ...env } : { ...process.env }
  for (const key of Object.keys(base)) {
    if (key.toUpperCase() === 'DSH_PERMISSION_MODE') {
      delete base[key]
    }
  }
  return base
}

async function probeDshCliIdentity(
  candidatePath: string,
  options: DshBinaryIdentityOptions
): Promise<boolean> {
  const { signal, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = options
  const env = await withCliRuntimeOnPathAsync(
    candidatePath,
    buildProbeEnv(options.env),
    signal ? { signal } : {}
  ).catch(() => buildProbeEnv(options.env))

  let helpResult
  try {
    helpResult = await runProcess({
      program: candidatePath,
      args: ['--help'],
      env,
      timeoutMs,
      maxOutputBytes: MAX_HELP_OUTPUT_BYTES,
      killOnOutputLimit: true,
      terminationBarrier: true,
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return false
  }
  if (helpResult.timedOut || helpResult.code !== 0) {
    return false
  }
  const helpOutput = `${helpResult.stdout}\n${helpResult.stderr}`
  if (isDeepSeekHarnessHelpOutput(helpOutput)) {
    return true
  }
  if (NON_DEEPSEEK_DSH_PATTERN.test(helpOutput)) {
    return false
  }

  let versionResult
  try {
    versionResult = await runProcess({
      program: candidatePath,
      args: ['--version'],
      env,
      timeoutMs,
      maxOutputBytes: MAX_VERSION_OUTPUT_BYTES,
      killOnOutputLimit: true,
      terminationBarrier: true,
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return false
  }
  if (versionResult.timedOut || versionResult.outputTruncated || versionResult.code !== 0) {
    return false
  }
  return isDeepSeekHarnessVersionOutput(`${versionResult.stdout}\n${versionResult.stderr}`)
}

/** Verifies that `candidatePath` is genuine DeepSeek Harness `dsh`, caching verdicts by file stat. */
export async function isDeepSeekHarnessDshBinary(
  candidatePath: string,
  options: DshBinaryIdentityOptions = {}
): Promise<boolean> {
  options.signal?.throwIfAborted()
  let stats: Stats
  let resolvedRealPath: string
  try {
    stats = await stat(candidatePath)
    if (!stats.isFile()) {
      return false
    }
    if (process.platform !== 'win32') {
      await access(candidatePath, fsConstants.X_OK)
      if ((stats.mode & 0o111) === 0) {
        return false
      }
    }
    resolvedRealPath = await realpath(candidatePath)
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return false
  }

  const cacheKey = `${candidatePath}\0${resolvedRealPath}\0${statFingerprint(stats)}`
  const cached = verifiedCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }

  const shareInFlight = !options.signal && options.timeoutMs === undefined
  if (shareInFlight) {
    const existing = inFlightChecks.get(cacheKey)
    if (existing) {
      return existing
    }
  }

  const check = (async (): Promise<boolean> => {
    const verdict =
      (await matchesKnownDeepSeekLayout(resolvedRealPath, stats)) ||
      (await probeDshCliIdentity(candidatePath, options))
    if (!options.signal?.aborted) {
      rememberVerdict(cacheKey, verdict)
    }
    return verdict
  })()

  if (!shareInFlight) {
    return check
  }
  inFlightChecks.set(cacheKey, check)
  try {
    return await check
  } finally {
    if (inFlightChecks.get(cacheKey) === check) {
      inFlightChecks.delete(cacheKey)
    }
  }
}
