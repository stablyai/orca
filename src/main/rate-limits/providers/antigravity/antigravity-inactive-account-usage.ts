import { AGY_FILE_STORAGE } from '../../../antigravity/profiles/agy-file-storage'
import { agyProfileRoutingEnabled } from '../../../../shared/shell/launch/agents/agy-shell-function'
import { profileUsage } from './antigravity-profile-usage'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { localAccountRuntimeTargetKey } from '../../../../shared/agent-accounts/local-account-runtime'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseAntigravityNativeCredential } from '../../../antigravity/native-credential-codec'
import {
  antigravityCredentialSlotOf,
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  writeUnifiedSessionFlag
} from '../../../antigravity/native-credential-slot'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  antigravityUsageArgsForVersion,
  supportsInactiveAntigravityUsageOnPlatform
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
  | { kind: 'ok'; limits: ProviderRateLimits; refreshedCredentials: string | null }
  | { kind: 'sign-in-hold'; refreshedCredentials: string | null }
  | { kind: 'unsupported-runtime' }
  | { kind: 'skipped'; probed?: true }
  | { kind: 'error'; refreshedCredentials: string | null }

export const toInactiveAntigravityRecordInput = (
  account: { id: string; credentials: string; profileRevision?: string },
  outcome: InactiveAntigravityReadResult | null
) =>
  outcome &&
  outcome.kind !== 'skipped' &&
  outcome.kind !== 'unsupported-runtime' &&
  outcome.kind !== 'sign-in-hold' &&
  (outcome.kind === 'ok' || outcome.refreshedCredentials)
    ? {
        accountId: account.id,
        originalCredentials: account.credentials,
        ...(account.profileRevision ? { profileRevision: account.profileRevision } : {}),
        refreshedCredentials: outcome.refreshedCredentials,
        limits: outcome.kind === 'ok' ? outcome.limits : null
      }
    : null

const activeInactiveAntigravityHomeNames = new Set<string>()

/** Only Google OAuth credentials carry Antigravity account quota; skip API-key/gcloud logins. */
export function isEligibleInactiveAntigravityCredential(
  credentials: string,
  method?: string
): boolean {
  try {
    return GOOGLE_OAUTH_AUTH_METHODS.has(
      method ?? parseAntigravityNativeCredential(credentials).authMethod
    )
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
    ...AGY_FILE_STORAGE,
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
  account: { id: string; credentials: string; profileRevision?: string },
  runner: HostAntigravityRunner & { verifiedVersion: string },
  options: {
    signal?: AbortSignal
    force?: boolean
    usageRootDir?: string
    now?: () => number
  } = {}
): Promise<InactiveAntigravityReadResult> {
  if (!supportsInactiveAntigravityUsageOnPlatform(runner.platform) || options.signal?.aborted) {
    return { kind: 'skipped' }
  }
  const runtimeKey = localAccountRuntimeTargetKey({ runtime: 'host', wslDistro: null })
  if (isAntigravityUsageRuntimeUnsupported(runtimeKey)) {
    return { kind: 'unsupported-runtime' }
  }
  const now = options.now ?? Date.now
  if (agyProfileRoutingEnabled()) {
    if (!account.profileRevision) {
      return { kind: 'skipped' }
    }
    if (
      antigravityUsageArgsForVersion(runner.verifiedVersion) !== ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS
    ) {
      return { kind: 'unsupported-runtime' }
    }
    const result = await profileUsage(
      runner,
      options.signal,
      {
        id: account.id,
        revision: account.profileRevision
      },
      options.force
    )
    if (result === 'network') {
      return { kind: 'error', refreshedCredentials: null }
    }
    if (result === 'sign-in-hold') {
      return { kind: 'sign-in-hold', refreshedCredentials: null }
    }
    return result ? classify(result, null) : { kind: 'unsupported-runtime' }
  }
  if (!isEligibleInactiveAntigravityCredential(account.credentials)) {
    return { kind: 'skipped' }
  }
  const slot = antigravityCredentialSlotOf(parseAntigravityNativeCredential(account.credentials))
  // An older agy reads only the legacy file, so it would find no login and may start a browser one.
  if (
    slot === 'unified' &&
    !hasReachedAppVersion(runner.verifiedVersion, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
  ) {
    return { kind: 'skipped' }
  }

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
    await writeFile(tokenPath, account.credentials, { mode: 0o600 })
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
    const hasInstallationId = await copyInstallationId(runner.homePath, cliDir)

    if (!hasInstallationId || options.signal?.aborted) {
      return { kind: 'skipped' }
    }

    const privateEnv = buildInactiveAntigravityProbeEnv(runner.env, privateHome)
    const usageArgs = antigravityUsageArgsForVersion(runner.verifiedVersion)
    const result = await runner.run(usageArgs, ANTIGRAVITY_USAGE_TIMEOUT_MS, {
      env: privateEnv,
      cwd: privateHome
    })
    const refreshedCredentials = await readRefreshedTokenFile(tokenPath, account.credentials)

    return classify(result, refreshedCredentials)
  } finally {
    await rm(privateHome, { recursive: true, force: true }).catch(() => {})
    activeInactiveAntigravityHomeNames.delete(dirName)
  }
  function classify(
    result: Awaited<ReturnType<HostAntigravityRunner['run']>>,
    refreshedCredentials: string | null
  ): InactiveAntigravityReadResult {
    if (result.sawModelTurn || stdoutShowsModelTurn(result.stdout)) {
      markAntigravityUsageRuntimeUnsupported(runtimeKey)
      return { kind: 'unsupported-runtime' }
    }
    const reading = parseAntigravityUsageStdout(result.stdout)

    if (options.signal?.aborted) {
      return { kind: 'skipped', probed: true }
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
  }
}
