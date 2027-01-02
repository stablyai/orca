import type {
  CopilotAccountStatus,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '#shared/errors/error-message'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  normalizeGitHubHost,
  readCopilotCliLogin,
  readCopilotCliUserCache,
  type CopilotCliCacheReading,
  type CopilotCliLogin
} from './copilot-cli-config'
import { copilotProvenanceKey, forgetGhMismatch, noteGhMismatch } from './copilot-account-status'
import {
  copilotUserResponseSchema,
  mapCopilotUserToRateLimits,
  type CopilotUserResponse
} from './copilot-usage-mapping'

const GH_COPILOT_USER_TIMEOUT_MS = 8_000

const NO_LOGIN_MESSAGE =
  'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.'

/** Failures that mean `gh` is not set up, a supported state rather than a failed refresh. */
const GH_SETUP_HINTS: Partial<Record<UsageRateLimitFailureKind, string>> = {
  'missing-credentials':
    "Showing Copilot CLI's cached usage. Sign in with `gh auth login` to refresh.",
  'cli-unavailable':
    "Showing Copilot CLI's cached usage. Install GitHub CLI and sign in to refresh."
}

type GhCopilotRead =
  | { status: 'ok'; response: CopilotUserResponse; login: string }
  | { status: 'error'; message: string; failureKind: UsageRateLimitFailureKind }

function classifyGhFailure(message: string): UsageRateLimitFailureKind {
  const lower = message.toLowerCase()
  if (lower.includes('enoent') || lower.includes('not recognized')) {
    return 'cli-unavailable'
  }
  if (
    /\b(?:http\s*)?401\b/.test(lower) ||
    lower.includes('not logged') ||
    lower.includes('auth login')
  ) {
    return 'missing-credentials'
  }
  if (/\b(?:http\s*)?(?:403|404)\b/.test(lower)) {
    return 'no-subscription'
  }
  if (/\b(?:http\s*)?429\b/.test(lower) || lower.includes('rate limit')) {
    return 'rate-limited'
  }
  return 'unknown'
}

async function fetchCopilotUserViaGh(host: string, signal?: AbortSignal): Promise<GhCopilotRead> {
  try {
    // Always pin `host` (even for github.com) so an ambient GH_HOST cannot redirect to a GHES instance.
    const { stdout } = await ghExecFileAsync(['api', '/copilot_internal/user'], {
      host,
      timeout: GH_COPILOT_USER_TIMEOUT_MS,
      signal,
      idempotent: true
    })
    const parsed = copilotUserResponseSchema.safeParse(JSON.parse(stdout))
    if (!parsed.success || !parsed.data.login) {
      return {
        status: 'error',
        message: 'Unexpected response from GitHub Copilot usage API.',
        failureKind: 'parse'
      }
    }
    return { status: 'ok', response: parsed.data, login: parsed.data.login }
  } catch (error) {
    const message = errorMessage(error)
    return { status: 'error', message, failureKind: classifyGhFailure(message) }
  }
}

export type CopilotUsageResolution = {
  configured: boolean
  rateLimits: ProviderRateLimits
  accountStatus: CopilotAccountStatus
}

function unavailableReading(args: {
  error: string
  failureKind: UsageRateLimitFailureKind
  login?: string | null
  host?: string | null
  status?: 'unavailable' | 'error'
}): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    monthly: null,
    buckets: [],
    updatedAt: Date.now(),
    error: args.error,
    status: args.status ?? 'unavailable',
    usageMetadata: {
      source: 'cli',
      failureKind: args.failureKind,
      ...(args.login
        ? {
            authProvenance: `${args.host ?? 'github.com'}:${args.login.toLowerCase()}`,
            account: { id: args.login, email: null }
          }
        : {})
    }
  }
}

/** Says why an ok CLI-cache reading cannot refresh; a cached reading without quota keeps its own reason. */
function cachedReading(args: {
  cliCache: CopilotCliCacheReading
  login: string
  host: string
  hint: string
  refreshNeedsGhSetup: boolean
}): ProviderRateLimits {
  const cached = mapCopilotUserToRateLimits({
    response: args.cliCache.response,
    login: args.login,
    host: args.host,
    credentialSource: 'cli-cache',
    updatedAt: args.cliCache.retrievedAtMs || Date.now()
  })
  if (cached.status !== 'ok') {
    return cached
  }
  return {
    ...cached,
    error: args.hint,
    usageMetadata: {
      ...cached.usageMetadata,
      ...(args.refreshNeedsGhSetup ? { refreshNeedsGhSetup: true } : {})
    }
  }
}

function signedInUsage(
  rateLimits: ProviderRateLimits,
  account: Pick<CopilotAccountStatus, 'login' | 'host' | 'source' | 'mismatchLogin' | 'error'>
): CopilotUsageResolution {
  return {
    configured: true,
    rateLimits,
    accountStatus: {
      signedIn: true,
      login: account.login,
      host: account.host,
      planType: rateLimits.planType ?? null,
      source: account.source,
      mismatchLogin: account.mismatchLogin,
      error: account.error
    }
  }
}

function usageFromGh(
  ghResult: Extract<GhCopilotRead, { status: 'ok' }>,
  host: string
): CopilotUsageResolution {
  const rateLimits = mapCopilotUserToRateLimits({
    response: ghResult.response,
    login: ghResult.login,
    host,
    credentialSource: 'gh-cli'
  })
  return signedInUsage(rateLimits, {
    login: ghResult.login,
    host,
    source: 'gh-cli',
    mismatchLogin: null,
    error: null
  })
}

/** Never show another GitHub account's quota when `gh` and Copilot CLI differ (#47203). */
function usageBesideOtherGhLogin(
  login: string,
  host: string,
  cliCache: CopilotCliCacheReading | null,
  ghLogin: string
): CopilotUsageResolution {
  if (cliCache) {
    const rateLimits = cachedReading({
      cliCache,
      login,
      host,
      hint: `Showing Copilot CLI's cached usage for @${login}. GitHub CLI is signed in as @${ghLogin}.`,
      refreshNeedsGhSetup: true
    })
    return signedInUsage(rateLimits, {
      login,
      host,
      source: 'cli-cache',
      mismatchLogin: ghLogin,
      error: null
    })
  }
  const error = `GitHub CLI is signed in as @${ghLogin}, while Copilot CLI uses @${login}.`
  return signedInUsage(
    unavailableReading({ error, failureKind: 'usage-unavailable', login, host }),
    { login, host, source: 'config', mismatchLogin: ghLogin, error }
  )
}

/** `gh` is unavailable or failed: fall back to Copilot CLI's own fresh cached snapshot for the same login. */
function usageWithoutGh(
  login: string,
  host: string,
  cliCache: CopilotCliCacheReading | null,
  failureKind: UsageRateLimitFailureKind,
  ghSetupHint: string | undefined
): CopilotUsageResolution {
  if (cliCache) {
    const rateLimits = cachedReading({
      cliCache,
      login,
      host,
      hint: ghSetupHint ?? "GitHub CLI could not refresh Copilot CLI's cached usage.",
      refreshNeedsGhSetup: ghSetupHint !== undefined
    })
    return signedInUsage(rateLimits, {
      login,
      host,
      source: 'cli-cache',
      mismatchLogin: null,
      error: null
    })
  }
  const error =
    'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.'
  return signedInUsage(unavailableReading({ error, failureKind, login, host }), {
    login,
    host,
    source: 'config',
    mismatchLogin: null,
    error
  })
}

/** Resolve Copilot account status and AI credits without using or storing any OAuth token. */
export async function resolveCopilotUsage(
  options: {
    signal?: AbortSignal
    readCliLogin?: () => Promise<CopilotCliLogin | null>
    readCliCache?: (
      expectedLogin: string | null,
      expectedHost: string | null
    ) => Promise<CopilotCliCacheReading | null>
    fetchGh?: (host: string, signal?: AbortSignal) => Promise<GhCopilotRead>
  } = {}
): Promise<CopilotUsageResolution> {
  const cliLogin = await (options.readCliLogin ?? readCopilotCliLogin)()
  const host = normalizeGitHubHost(cliLogin?.host)
  const cliCache = await (
    options.readCliCache ??
    ((login, targetHost) => readCopilotCliUserCache(login, { expectedHost: targetHost }))
  )(cliLogin?.login ?? null, cliLogin ? host : null)
  const expectedLogin = cliLogin?.login ?? cliCache?.response.login ?? null

  // Never guess from whatever account `gh` happens to be logged into when Copilot CLI has no login.
  if (!expectedLogin) {
    return {
      configured: false,
      rateLimits: unavailableReading({
        error: NO_LOGIN_MESSAGE,
        failureKind: 'missing-credentials'
      }),
      accountStatus: {
        signedIn: false,
        login: null,
        host: null,
        planType: null,
        source: null,
        mismatchLogin: null,
        error: null
      }
    }
  }

  const provenanceKey = copilotProvenanceKey(host, expectedLogin)
  const trackMismatch = !options.fetchGh
  const ghResult = await (options.fetchGh ?? fetchCopilotUserViaGh)(host, options.signal)
  if (ghResult.status === 'ok') {
    if (ghResult.login.toLowerCase() === expectedLogin.toLowerCase()) {
      if (trackMismatch) {
        forgetGhMismatch(provenanceKey)
      }
      return usageFromGh(ghResult, host)
    }
    if (trackMismatch) {
      noteGhMismatch(provenanceKey, ghResult.login)
    }
    return usageBesideOtherGhLogin(expectedLogin, host, cliCache, ghResult.login)
  }

  const ghSetupHint = GH_SETUP_HINTS[ghResult.failureKind]
  if (trackMismatch && ghSetupHint) {
    forgetGhMismatch(provenanceKey)
  }
  return usageWithoutGh(expectedLogin, host, cliCache, ghResult.failureKind, ghSetupHint)
}

export async function fetchCopilotRateLimits(options: {
  signal?: AbortSignal
}): Promise<{ configured: boolean; rateLimits: ProviderRateLimits }> {
  const resolved = await resolveCopilotUsage({ signal: options.signal })
  return { configured: resolved.configured, rateLimits: resolved.rateLimits }
}
