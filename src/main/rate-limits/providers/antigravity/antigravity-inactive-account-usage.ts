import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { localAccountRuntimeTargetKey } from '../../../../shared/agent-accounts/local-account-runtime'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseAntigravityNativeCredential } from '../../../antigravity/native-credential-codec'
import {
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_TIMEOUT_MS
} from './antigravity-usage-command'
import { stderrShowsInteractiveSignIn } from './antigravity-usage-error'
import {
  isAntigravityUsageRuntimeUnsupported,
  markAntigravityUsageRuntimeUnsupported
} from './antigravity-usage-fetcher'
import type { HostAntigravityRunner } from './antigravity-usage-host-program'
import {
  parseAntigravityUsageStdout,
  projectAntigravityUsageLimits,
  stdoutShowsModelTurn
} from './antigravity-usage-response'

// AGY_CLI_FORCE_FILE_TOKEN_STORAGE is honored by agy starting in 1.5.16.
export const ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION = '1.5.16'
const ANTIGRAVITY_INACTIVE_USAGE_DIR = 'antigravity-usage'
const ANTIGRAVITY_CLI_DATA_SUBPATH = ['.gemini', 'antigravity-cli'] as const
const ANTIGRAVITY_TOKEN_FILE = 'antigravity-oauth-token'
const ANTIGRAVITY_INSTALLATION_ID_FILE = 'installation_id'
const MAX_INSTALLATION_ID_BYTES = 4096
const MAX_REFRESHED_TOKEN_BYTES = 64 * 1024

const GOOGLE_OAUTH_AUTH_METHODS = new Set(['', 'consumer', 'oauth-personal', 'oauth-business'])

const SCRUBBED_ENV_KEYS = new Set(
  [
    'AGY_ADC_AUTH GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS',
    'GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION GOOGLE_CLOUD_QUOTA_PROJECT GOOGLE_GENAI_USE_VERTEXAI',
    'GCLOUD_PROJECT CLOUDSDK_CORE_PROJECT AGY_ACP_CCPA_PROJECT AGY_ACP_ENABLE_OAUTH GEMINI_HOME',
    'AGY_ACP_FORCE_FILE_STORAGE AGY_CLI_FORCE_FILE_TOKEN_STORAGE AGY_CLI_DISABLE_AUTO_UPDATE',
    'BROWSER PYTHONUNBUFFERED ELECTRON_RUN_AS_NODE CHROME_CRASHPAD_PIPE_NAME HOME USERPROFILE'
  ]
    .join(' ')
    .split(' ')
)

export type InactiveAntigravityReadResult =
  | { kind: 'ok'; limits: ProviderRateLimits; refreshedCredentials: string | null }
  | { kind: 'sign-in-hold'; refreshedCredentials: string | null }
  | { kind: 'unsupported-runtime' }
  | { kind: 'skipped' }
  | { kind: 'error'; refreshedCredentials: string | null }

/** Only Google OAuth credentials carry Antigravity account quota; skip API-key/gcloud logins. */
export function isEligibleInactiveAntigravityCredential(credentials: string): boolean {
  try {
    const parsed = parseAntigravityNativeCredential(credentials)
    return GOOGLE_OAUTH_AUTH_METHODS.has(parsed.authMethod)
  } catch {
    return false
  }
}

/** Keeps agy on the private copied token file and off the OS keyring and Google key/ADC env. */
export function buildInactiveAntigravityProbeEnv(
  baseEnv: NodeJS.ProcessEnv,
  privateHome: string
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!SCRUBBED_ENV_KEYS.has(key.toUpperCase())) {
      env[key] = value
    }
  }
  return {
    ...env,
    HOME: privateHome,
    USERPROFILE: privateHome,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    ...ANTIGRAVITY_PROBE_ENV
  }
}

function resolveUsageRoot(usageRootDir?: string): string {
  return (
    usageRootDir ?? join(getAppEnvironment().getPath('userData'), ANTIGRAVITY_INACTIVE_USAGE_DIR)
  )
}

/** Removes any private homes left behind by an interrupted process before starting a new pass. */
export async function sweepStaleInactiveAntigravityHomes(usageRootDir?: string): Promise<void> {
  const root = resolveUsageRoot(usageRootDir)
  const entries = await readdir(root).catch(() => [])
  await Promise.all(
    entries.map((name) => rm(join(root, name), { recursive: true, force: true }).catch(() => {}))
  )
}

async function readBoundedFile(path: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
      return null
    }
    const bytes = await readFile(path)
    return bytes.byteLength > 0 && bytes.byteLength <= maxBytes ? bytes : null
  } catch {
    return null
  }
}

async function copyInstallationId(realHomePath: string, cliDir: string): Promise<void> {
  const source = join(
    realHomePath,
    ...ANTIGRAVITY_CLI_DATA_SUBPATH,
    ANTIGRAVITY_INSTALLATION_ID_FILE
  )
  const bytes = await readBoundedFile(source, MAX_INSTALLATION_ID_BYTES)
  if (!bytes) {
    return
  }
  try {
    const destination = join(cliDir, ANTIGRAVITY_INSTALLATION_ID_FILE)
    await writeFile(destination, bytes, { mode: 0o600 })
    await chmod(destination, 0o600)
  } catch {
    // Missing or unreadable installation_id should not block reading usage.
  }
}

async function readRefreshedTokenFile(
  tokenPath: string,
  originalCredentials: string
): Promise<string | null> {
  const bytes = await readBoundedFile(tokenPath, MAX_REFRESHED_TOKEN_BYTES)
  if (!bytes) {
    return null
  }
  try {
    const text = bytes.toString('utf8')
    if (!Buffer.from(text, 'utf8').equals(bytes) || text === originalCredentials) {
      return null
    }
    parseAntigravityNativeCredential(text)
    return text
  } catch {
    return null
  }
}

export async function fetchInactiveAntigravityAccountUsage(
  account: { id: string; credentials: string },
  runner: HostAntigravityRunner,
  options: {
    signal?: AbortSignal
    usageRootDir?: string
    now?: () => number
  } = {}
): Promise<InactiveAntigravityReadResult> {
  if (runner.platform === 'win32' || options.signal?.aborted) {
    return { kind: 'skipped' }
  }
  const runtimeKey = localAccountRuntimeTargetKey({ runtime: 'host', wslDistro: null })
  if (isAntigravityUsageRuntimeUnsupported(runtimeKey)) {
    return { kind: 'unsupported-runtime' }
  }
  if (!isEligibleInactiveAntigravityCredential(account.credentials)) {
    return { kind: 'skipped' }
  }

  const now = options.now ?? Date.now
  const root = resolveUsageRoot(options.usageRootDir)
  const safeId = createHash('sha256').update(account.id).digest('hex').slice(0, 16)
  const privateHome = join(root, `${safeId}-${randomUUID()}`)
  const cliDir = join(privateHome, ...ANTIGRAVITY_CLI_DATA_SUBPATH)
  const tokenPath = join(cliDir, ANTIGRAVITY_TOKEN_FILE)

  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await mkdir(privateHome, { recursive: true, mode: 0o700 })
    await mkdir(cliDir, { recursive: true, mode: 0o700 })
    await writeFile(tokenPath, account.credentials, { mode: 0o600 })
    await chmod(tokenPath, 0o600)
    await copyInstallationId(runner.homePath, cliDir)

    if (options.signal?.aborted) {
      return { kind: 'skipped' }
    }

    const privateEnv = buildInactiveAntigravityProbeEnv(runner.env, privateHome)
    const result = await runner.run(ANTIGRAVITY_USAGE_ARGS, ANTIGRAVITY_USAGE_TIMEOUT_MS, {
      env: privateEnv,
      cwd: privateHome
    })
    const refreshedCredentials = await readRefreshedTokenFile(tokenPath, account.credentials)

    const reading = parseAntigravityUsageStdout(result.stdout)
    // Check valid reading before model-turn evidence so a billed turn latches unsupported immediately.
    if (!reading && (result.sawModelTurn || stdoutShowsModelTurn(result.stdout))) {
      markAntigravityUsageRuntimeUnsupported(runtimeKey)
      return { kind: 'unsupported-runtime' }
    }
    if (options.signal?.aborted) {
      return { kind: 'skipped' }
    }
    if (
      !reading &&
      (result.timedOut || result.code !== 0) &&
      stderrShowsInteractiveSignIn(result.stderr)
    ) {
      return { kind: 'sign-in-hold', refreshedCredentials }
    }
    if (result.proxyError || result.timedOut || !reading || reading.buckets.length === 0) {
      return { kind: 'error', refreshedCredentials }
    }

    const projected = projectAntigravityUsageLimits(reading, now())
    return {
      kind: 'ok',
      limits: {
        ...projected,
        usageMetadata: { ...projected.usageMetadata, authProvenance: runtimeKey }
      },
      refreshedCredentials
    }
  } finally {
    await rm(privateHome, { recursive: true, force: true }).catch(() => {})
  }
}
