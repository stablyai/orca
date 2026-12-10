import type {
  CopilotAccountStatus,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  normalizeGitHubHost,
  readCopilotCliLogin,
  readCopilotCliUserCache,
  type CopilotCliCacheReading,
  type CopilotCliLogin
} from './copilot-cli-config'
import {
  copilotUserResponseSchema,
  formatCopilotPlanType,
  mapCopilotUserToRateLimits,
  type CopilotUserResponse
} from './copilot-usage-mapping'

const GH_COPILOT_USER_TIMEOUT_MS = 8_000
const lastObservedGhMismatch = new Map<string, string>()

function copilotProvenanceKey(host: string, login: string): string {
  return `${host}:${login.toLowerCase()}`
}

const NO_LOGIN_MESSAGE =
  'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.'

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
    const message = error instanceof Error ? error.message : String(error)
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
    /** Where the missing sign-in was looked for, e.g. a WSL distro rather than this computer. */
    noLoginMessage?: string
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
        error: options.noLoginMessage ?? NO_LOGIN_MESSAGE,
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
        lastObservedGhMismatch.delete(provenanceKey)
      }
      const rateLimits = mapCopilotUserToRateLimits({
        response: ghResult.response,
        login: ghResult.login,
        host,
        credentialSource: 'gh-cli'
      })
      return {
        configured: true,
        rateLimits,
        accountStatus: {
          signedIn: true,
          login: ghResult.login,
          host,
          planType: rateLimits.planType ?? null,
          source: 'gh-cli',
          mismatchLogin: null,
          error: null
        }
      }
    }
    if (trackMismatch) {
      lastObservedGhMismatch.set(provenanceKey, ghResult.login)
    }
    // Never show another GitHub account's quota when `gh` and Copilot CLI differ (#47203).
    if (cliCache) {
      const rateLimits = mapCopilotUserToRateLimits({
        response: cliCache.response,
        login: expectedLogin,
        host,
        credentialSource: 'cli-cache',
        updatedAt: cliCache.retrievedAtMs || Date.now()
      })
      return {
        configured: true,
        rateLimits,
        accountStatus: {
          signedIn: true,
          login: expectedLogin,
          host,
          planType: rateLimits.planType ?? null,
          source: 'cli-cache',
          mismatchLogin: ghResult.login,
          error: null
        }
      }
    }
    const mismatchMessage = `GitHub CLI is signed in as @${ghResult.login}, while Copilot CLI uses @${expectedLogin}.`
    return {
      configured: true,
      rateLimits: unavailableReading({
        error: mismatchMessage,
        failureKind: 'usage-unavailable',
        login: expectedLogin,
        host
      }),
      accountStatus: {
        signedIn: true,
        login: expectedLogin,
        host,
        planType: null,
        source: 'config',
        mismatchLogin: ghResult.login,
        error: mismatchMessage
      }
    }
  }

  // `gh` is unavailable or failed: fall back to Copilot CLI's own fresh cached snapshot for the same login.
  if (
    trackMismatch &&
    (ghResult.failureKind === 'missing-credentials' || ghResult.failureKind === 'cli-unavailable')
  ) {
    lastObservedGhMismatch.delete(provenanceKey)
  }
  if (cliCache) {
    const rateLimits = mapCopilotUserToRateLimits({
      response: cliCache.response,
      login: expectedLogin,
      host,
      credentialSource: 'cli-cache',
      updatedAt: cliCache.retrievedAtMs || Date.now()
    })
    return {
      configured: true,
      rateLimits,
      accountStatus: {
        signedIn: true,
        login: expectedLogin,
        host,
        planType: rateLimits.planType ?? null,
        source: 'cli-cache',
        mismatchLogin: null,
        error: null
      }
    }
  }

  const hint =
    'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.'
  return {
    configured: true,
    rateLimits: unavailableReading({
      error: hint,
      failureKind: ghResult.failureKind,
      login: expectedLogin,
      host
    }),
    accountStatus: {
      signedIn: true,
      login: expectedLogin,
      host,
      planType: null,
      source: 'config',
      mismatchLogin: null,
      error: hint
    }
  }
}

/** Local-only account status read for Settings so opening Accounts never double-spawns `gh`. */
export async function getCopilotAccountStatus(): Promise<CopilotAccountStatus> {
  const cliLogin = await readCopilotCliLogin()
  const host = normalizeGitHubHost(cliLogin?.host)
  const cliCache = await readCopilotCliUserCache(cliLogin?.login ?? null, {
    expectedHost: cliLogin ? host : null
  })
  const login = cliLogin?.login ?? cliCache?.response.login ?? null
  if (!login) {
    return {
      signedIn: false,
      login: null,
      host: null,
      planType: null,
      source: null,
      mismatchLogin: null,
      error: null
    }
  }
  return {
    signedIn: true,
    login,
    host,
    planType: formatCopilotPlanType(cliCache?.response),
    source: cliCache ? 'cli-cache' : 'config',
    mismatchLogin: lastObservedGhMismatch.get(copilotProvenanceKey(host, login)) ?? null,
    error: null
  }
}

export async function fetchCopilotRateLimits(options: {
  signal?: AbortSignal
}): Promise<{ configured: boolean; rateLimits: ProviderRateLimits }> {
  const resolved = await resolveCopilotUsage({ signal: options.signal })
  return { configured: resolved.configured, rateLimits: resolved.rateLimits }
}
