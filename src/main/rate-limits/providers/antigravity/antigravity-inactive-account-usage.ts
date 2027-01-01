import { ANTIGRAVITY_CLI_LOGIN_ID } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { recordAgyAccountResult as countAgy } from '../../../telemetry/agy-account-result'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { localAccountRuntimeTargetKey } from '../../../../shared/agent-accounts/local-account-runtime'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { savedAgyMinimum } from '../../../antigravity/antigravity-cli-version'
import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveAntigravityUsageRecordInput } from '../../../antigravity/accounts/native-account-inactive-usage'
import { parseAntigravityNativeCredential } from '../../../antigravity/credentials/native-credential-codec'
import {
  antigravityCredentialSlotOf,
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  writeUnifiedSessionFlag
} from '../../../antigravity/credentials/native-credential-slot'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  antigravityUsageArgsForVersion,
  supportsInactiveAntigravityUsageOnPlatform
} from './antigravity-usage-command'
import {
  antigravityUsageTimedOut,
  antigravityUsageFailed,
  antigravityUsageUnavailable
} from './antigravity-usage-credential-gate'
import {
  buildMissingAntigravityReadingResult,
  ANTIGRAVITY_NO_QUOTA_REASON,
  stderrShowsInteractiveSignIn
} from './antigravity-usage-error'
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

export const ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION = savedAgyMinimum()
const ANTIGRAVITY_INACTIVE_USAGE_DIR = 'antigravity-usage'
const ANTIGRAVITY_CLI_DATA_SUBPATH = ['.gemini', 'antigravity-cli'] as const
const ANTIGRAVITY_INSTALLATION_ID_FILE = 'installation_id'
const MAX_INSTALLATION_ID_BYTES = 4096
const MAX_REFRESHED_TOKEN_BYTES = 64 * 1024

const GOOGLE_OAUTH_AUTH_METHODS = new Set([
  '',
  'consumer',
  'business',
  'oauth-personal',
  'oauth-business'
])

const SCRUBBED_ENV_KEYS = new Set(
  [
    'AGY_ADC_AUTH GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS',
    'GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION GOOGLE_CLOUD_QUOTA_PROJECT GOOGLE_GENAI_USE_VERTEXAI',
    'GCLOUD_PROJECT CLOUDSDK_CORE_PROJECT AGY_ACP_CCPA_PROJECT AGY_ACP_ENABLE_OAUTH GEMINI_HOME GEMINI_DIR',
    'AGY_ACP_FORCE_FILE_STORAGE AGY_CLI_FORCE_FILE_TOKEN_STORAGE AGY_CLI_DISABLE_AUTO_UPDATE',
    'AGY_UNIFIED_LOGIN AGY_ENABLE_SHARED_SERVER AGY_CLI_EMBEDDED AGY_CLI_TOKEN_SEEDED AGY_ACCOUNT',
    'ANTIGRAVITY_APP_DATA_DIR ANTIGRAVITY_CONFIG_REL_DIR ANTIGRAVITY_GEMINI_DIR',
    'JETSKI_APP_DATA_DIR JETSKI_OAUTH_TOKEN XDG_CONFIG_HOME',
    'BROWSER PYTHONUNBUFFERED ELECTRON_RUN_AS_NODE CHROME_CRASHPAD_PIPE_NAME HOME USERPROFILE'
  ]
    .join(' ')
    .split(' ')
)

export type InactiveAntigravityReadResult =
  | { kind: 'ok'; limits: ProviderRateLimits }
  | { kind: 'sign-in-hold' }
  | { kind: 'unsupported-runtime' }
  | { kind: 'skipped'; probed?: true }
  | { kind: 'error'; limits?: ProviderRateLimits }

const activeInactiveAntigravityHomeNames = new Set<string>()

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
    AGY_UNIFIED_LOGIN: '1',
    ...ANTIGRAVITY_PROBE_ENV
  }
}

const usageRootPath = (dir?: string): string =>
  dir ?? join(getAppEnvironment().getPath('userData'), ANTIGRAVITY_INACTIVE_USAGE_DIR)

/** Removes any private homes left behind by an interrupted process before starting a new pass. */
export async function sweepStaleInactiveAntigravityHomes(usageRootDir?: string): Promise<void> {
  const root = usageRootPath(usageRootDir)
  const entries = await readdir(root).catch(() => [])
  await Promise.all(
    entries
      .filter((n) => !activeInactiveAntigravityHomeNames.has(n))
      .map((n) => rm(join(root, n), { recursive: true, force: true }).catch(() => {}))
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

async function copyInstallationId(realHomePath: string, cliDir: string): Promise<boolean> {
  const bytes = await readBoundedFile(
    join(realHomePath, ...ANTIGRAVITY_CLI_DATA_SUBPATH, ANTIGRAVITY_INSTALLATION_ID_FILE),
    MAX_INSTALLATION_ID_BYTES
  )
  if (!bytes) {
    return false
  }
  const dest = join(cliDir, ANTIGRAVITY_INSTALLATION_ID_FILE)
  return writeFile(dest, bytes, { mode: 0o600 })
    .then(() => chmod(dest, 0o600))
    .then(() => true)
    .catch(() => false)
}

async function readRefreshedTokenFile(tokenPath: string, original: string): Promise<string | null> {
  const bytes = await readBoundedFile(tokenPath, MAX_REFRESHED_TOKEN_BYTES)
  const text = bytes?.toString('utf8')
  if (!bytes || !text || !Buffer.from(text, 'utf8').equals(bytes) || text === original) {
    return null
  }
  try {
    parseAntigravityNativeCredential(text)
    return text
  } catch {
    return null
  }
}

export async function fetchInactiveAntigravityAccountUsage(
  account: {
    id: string
    credentials: string
    profile?: InactiveAntigravityUsageRecordInput['profile']
  },
  runner: HostAntigravityRunner & { verifiedVersion: string },
  options: {
    signal?: AbortSignal
    usageRootDir?: string
    now?: () => number
    saveRenewal?: (input: InactiveAntigravityUsageRecordInput) => Promise<void>
  } = {}
): Promise<InactiveAntigravityReadResult> {
  if (!supportsInactiveAntigravityUsageOnPlatform(runner.platform) || options.signal?.aborted) {
    return { kind: 'skipped' }
  }
  const runtimeKey = localAccountRuntimeTargetKey({ runtime: 'host', wslDistro: null })
  if (isAntigravityUsageRuntimeUnsupported(runtimeKey, runner.program, runner.verifiedVersion)) {
    return { kind: 'unsupported-runtime' }
  }
  if (
    runner.platform === 'darwin' &&
    ((!account.profile && account.id !== ANTIGRAVITY_CLI_LOGIN_ID) ||
      !hasReachedAppVersion(runner.verifiedVersion, savedAgyMinimum(runner.platform)))
  ) {
    return { kind: 'skipped' }
  }
  let credentials = account.credentials
  if (account.profile) {
    const { prepareProfileUsage } =
      await import('../../../antigravity/accounts/native-account-profile')
    credentials = await prepareProfileUsage(account.profile)
  }
  if (!account.profile && !isEligibleInactiveAntigravityCredential(credentials)) {
    return { kind: 'skipped' }
  }
  const slot = antigravityCredentialSlotOf(parseAntigravityNativeCredential(credentials))
  // An older agy reads only the legacy file, so it would find no login and may start a browser one.
  if (
    slot === 'unified' &&
    !hasReachedAppVersion(runner.verifiedVersion, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
  ) {
    return { kind: 'skipped' }
  }

  const now = options.now ?? Date.now
  const root = usageRootPath(options.usageRootDir)
  const safeId = createHash('sha256').update(account.id).digest('hex').slice(0, 16)
  const dirName = `${safeId}-${randomUUID()}`
  const privateHome = join(root, dirName)
  const cliDir = join(privateHome, ...ANTIGRAVITY_CLI_DATA_SUBPATH)
  const tokenPath = join(cliDir, antigravityTokenFileForSlot(slot))
  activeInactiveAntigravityHomeNames.add(dirName)

  try {
    await mkdir(cliDir, { recursive: true, mode: 0o700 })
    await chmod(privateHome, 0o700)
    await writeFile(tokenPath, credentials, { mode: 0o600 })
    await chmod(tokenPath, 0o600)
    // The probe keeps agy on its file store, where this flag selects the unified slot.
    if (slot === 'unified') {
      await writeUnifiedSessionFlag(
        antigravityUnifiedSessionFlagPath({
          userHome: privateHome,
          appDataDir: cliDir,
          keyringBypassed: true
        })
      )
    }
    let hasInstallationId = await copyInstallationId(runner.homePath, cliDir)
    if (!hasInstallationId && account.profile?.appData) {
      const { shareAntigravityInstallationId } =
        await import('../../../antigravity/orca-home/antigravity-installation-id')
      await shareAntigravityInstallationId(account.profile.appData, cliDir)
      hasInstallationId = Boolean(
        await readBoundedFile(
          join(cliDir, ANTIGRAVITY_INSTALLATION_ID_FILE),
          MAX_INSTALLATION_ID_BYTES
        )
      )
    }

    if (!hasInstallationId || options.signal?.aborted) {
      return { kind: 'skipped' }
    }

    const privateEnv = isolatedUsageEnvironment(runner, privateHome)
    const usageArgs = antigravityUsageArgsForVersion(runner.verifiedVersion)
    const startedAt = now()
    let limits: ProviderRateLimits | undefined
    try {
      const result = await runner.run(usageArgs, ANTIGRAVITY_USAGE_TIMEOUT_MS, {
        env: privateEnv,
        cwd: privateHome
      })

      const reading = parseAntigravityUsageStdout(result.stdout)
      // Check valid reading before model-turn evidence so a billed turn latches unsupported immediately.
      if (!reading && (result.sawModelTurn || stdoutShowsModelTurn(result.stdout))) {
        markAntigravityUsageRuntimeUnsupported(runtimeKey, runner.program, runner.verifiedVersion)
        return { kind: 'unsupported-runtime' }
      }
      if (options.signal?.aborted) {
        return { kind: 'skipped', probed: true }
      }
      if (
        !reading &&
        (result.timedOut || result.code !== 0) &&
        stderrShowsInteractiveSignIn(result.stderr)
      ) {
        return { kind: 'sign-in-hold' }
      }
      if (result.proxyError || result.timedOut || !reading || reading.buckets.length === 0) {
        return probeFailure(result, Boolean(reading), Boolean(account.profile), now())
      }

      const projected = projectAntigravityUsageLimits(reading, startedAt)
      limits = {
        ...projected,
        usageMetadata: { ...projected.usageMetadata, authProvenance: runtimeKey }
      }
      return { kind: 'ok', limits }
    } finally {
      const refreshedCredentials = await readRefreshedTokenFile(tokenPath, credentials)
      if (refreshedCredentials) {
        await options.saveRenewal?.({
          accountId: account.id,
          originalCredentials: account.credentials,
          ...(account.profile && { profile: account.profile }),
          refreshedCredentials,
          limits
        })
      }
    }
  } finally {
    await rm(privateHome, { recursive: true, force: true }).catch(() => {})
    activeInactiveAntigravityHomeNames.delete(dirName)
  }
}

function probeFailure(
  result: Awaited<ReturnType<HostAntigravityRunner['run']>>,
  hasReading: boolean,
  profile: boolean,
  at: number
): InactiveAntigravityReadResult {
  if (!profile) {
    return { kind: 'error' }
  }
  if (result.proxyError || result.timedOut) {
    countAgy('offline')
  }
  const failure = result.proxyError
    ? antigravityUsageFailed(result.proxyError, 'network', at)
    : result.timedOut
      ? antigravityUsageTimedOut(at)
      : !hasReading
        ? buildMissingAntigravityReadingResult(result, at)
        : antigravityUsageUnavailable(ANTIGRAVITY_NO_QUOTA_REASON, 'usage-unavailable', at)
  return { kind: 'error', limits: failure }
}

function isolatedUsageEnvironment(runner: HostAntigravityRunner, privateHome: string) {
  const base =
    runner.platform === 'darwin'
      ? Object.fromEntries(
          Object.entries(runner.env).filter(([key]) =>
            /^(PATH|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|ORCA_BACKGROUND_LAUNCH)$/i.test(key)
          )
        )
      : runner.env
  const privateEnv = buildInactiveAntigravityProbeEnv(base, privateHome)
  if (runner.platform === 'darwin') {
    Object.assign(privateEnv, {
      TMPDIR: privateHome,
      TMP: privateHome,
      TEMP: privateHome,
      BROWSER: 'false'
    })
  }
  return privateEnv
}
