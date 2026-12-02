import type {
  CopilotAccountStatus,
  CopilotConfigRead
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { copilotUnconfirmedAccount } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'

export type CopilotCliUserRead = {
  /** Unused while the account is unconfirmed. A cache payload is not that account's allowance. */
  payload: unknown
  /** Unused while the account is unconfirmed. config.json is not opened. */
  configLogin: string | null
  /** Unused while the account is unconfirmed. */
  retrievedAt: number | null
  /** `unconfirmed` means this read did not open config.json. */
  configRead: CopilotConfigRead
}

type CacheEntry = {
  response: unknown
  login: string | null
  sortAt: number
  retrievedAt: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function premiumEntitlement(payload: unknown): number {
  if (!isRecord(payload) || !isRecord(payload.quota_snapshots)) {
    return 0
  }
  const premium = payload.quota_snapshots.premium_interactions
  if (!isRecord(premium) || typeof premium.entitlement !== 'number') {
    return 0
  }
  return premium.entitlement
}

function cacheEntries(cache: unknown): CacheEntry[] {
  if (!isRecord(cache) || !isRecord(cache.copilotUserCache)) {
    return []
  }
  return Object.values(cache.copilotUserCache).flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.response)) {
      return []
    }
    const parsed =
      typeof entry.retrievedAt === 'string' ? Date.parse(entry.retrievedAt) : Number.NaN
    const retrievedAt = Number.isFinite(parsed) ? parsed : null
    const entryLogin = typeof entry.response.login === 'string' ? entry.response.login : null
    return [
      {
        response: entry.response,
        login: entryLogin,
        sortAt: retrievedAt ?? 0,
        retrievedAt
      }
    ]
  })
}

/** The selected entry keeps its stored time. An unparseable time sorts last and is not an observation. */
function selectCopilotCliUserEntry(
  cache: unknown,
  login: string | null
): { response: unknown; retrievedAt: number | null } {
  const entries = cacheEntries(cache)
  if (login) {
    const found = entries.find((entry) => entry.login === login)
    return found
      ? { response: found.response, retrievedAt: found.retrievedAt }
      : { response: null, retrievedAt: null }
  }
  const newest = entries
    .filter((entry) => premiumEntitlement(entry.response) > 0)
    .sort((left, right) => right.sortAt - left.sortAt)[0]
  return newest
    ? { response: newest.response, retrievedAt: newest.retrievedAt }
    : { response: null, retrievedAt: null }
}

/** Picks the configured Copilot CLI login. Allowance is the fallback only when no login is set. */
export function selectCopilotCliUserPayload(cache: unknown, login: string | null): unknown {
  return selectCopilotCliUserEntry(cache, login).response ?? null
}

export function copilotAccountFromFiles(
  config: unknown,
  cache: unknown
): { signedIn: boolean; login: string | null; planType: string | null } {
  // Sign-in is config.json only. A cache payload can belong to a previous login and is not an account.
  const configLogin = loginFromConfig(config)
  const payload = selectCopilotCliUserPayload(cache, configLogin)
  const planType =
    configLogin && isRecord(payload) && typeof payload.copilot_plan === 'string'
      ? payload.copilot_plan
      : null
  return { signedIn: configLogin !== null, login: configLogin, planType }
}

function loginFromConfig(config: unknown): string | null {
  if (!isRecord(config) || !isRecord(config.lastLoggedInUser)) {
    return null
  }
  return typeof config.lastLoggedInUser.login === 'string' ? config.lastLoggedInUser.login : null
}

/** The account is unconfirmed. config.json can hold a token, so this path does not open or parse it. */
export function readCopilotCliAccount(): Promise<CopilotAccountStatus> {
  return Promise.resolve(copilotUnconfirmedAccount())
}

/** Usage has the same unconfirmed account. This path does not open config.json or the usage cache. */
export function readCopilotCliUser(): Promise<CopilotCliUserRead> {
  return Promise.resolve({
    payload: null,
    configLogin: null,
    retrievedAt: null,
    configRead: 'unconfirmed'
  })
}
