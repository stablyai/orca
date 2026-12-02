// What a usage-limited Antigravity chat's hold needs about agy's saved accounts and chat sign-in
// method: what billing identity a start would launch on now, its label, and word when it changes.

import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  onAntigravityChatAuthChanged,
  savedChatAuthOverridesAgyHost
} from './antigravity-chat-route'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'

export const ANTIGRAVITY_AUTH_ACCOUNT_IDS = {
  oauthPersonal: 'auth:oauth-personal',
  oauthBusiness: 'auth:oauth-business',
  geminiApiKey: 'auth:gemini-api-key',
  agentPlatform: 'auth:agent-platform'
} as const

const BUSINESS_PREFIX = `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:`

const onHostAgy = (record: Pick<AgentSessionRecord, 'provider' | 'location'>): boolean =>
  record.provider === 'antigravity' && record.location.wslDistro === null

/** Billing/auth identity for an Antigravity launch: distinguishes saved Google accounts and
 *  sign-in methods (`gemini-api-key`, `agent-platform`, `oauth-business`, `oauth-personal`) within
 *  the same account home. `savedAccountId === null` means the Google selection is unknown or stuck. */
export function antigravityBillingAccountId(
  savedChatAuth: unknown,
  savedAccountId: string | null | undefined,
  onAgyHostHome: boolean
): string | undefined {
  const { method } = resolveAntigravityChatAuthConfig(savedChatAuth)
  if (method === 'gemini-api-key') {
    return ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey
  }
  if (method === 'agent-platform') {
    return ANTIGRAVITY_AUTH_ACCOUNT_IDS.agentPlatform
  }
  if (savedAccountId === null) {
    return undefined
  }
  if (method === 'oauth-business' && !onAgyHostHome) {
    return savedAccountId
      ? `${BUSINESS_PREFIX}${savedAccountId}`
      : ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness
  }
  return savedAccountId || ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
}

/** Label for a billing/auth identity when a chat moves onto an account still out of quota. */
export function antigravityBillingAccountLabel(accountId: string): string | undefined {
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey) {
    return 'Gemini API key'
  }
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.agentPlatform) {
    return 'Google Agent Platform'
  }
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal) {
    return 'Google account'
  }
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness) {
    return 'Gemini Enterprise'
  }
  if (accountId.startsWith(BUSINESS_PREFIX)) {
    return AGY_HOST_SELECTION.email(accountId.slice(BUSINESS_PREFIX.length)) ?? 'Gemini Enterprise'
  }
  return AGY_HOST_SELECTION.email(accountId) ?? undefined
}

function authWitness(savedChatAuth: unknown): string {
  return resolveAntigravityChatAuthConfig(savedChatAuth).method
}

export function agyUsageLimitAccounts(readChatAuth: () => unknown = () => undefined) {
  return {
    launchAccountId: (record: AgentSessionRecord): string | undefined => {
      if (!onHostAgy(record)) {
        return undefined
      }
      const chatAuth = readChatAuth()
      if (savedChatAuthOverridesAgyHost(chatAuth)) {
        return antigravityBillingAccountId(
          chatAuth,
          undefined,
          isAntigravityHostAccountHome(record.accountHome)
        )
      }
      if (AGY_HOST_SELECTION.current() === null) {
        // Nothing read the saved accounts since Orca started; the next sweep pass has them.
        void AGY_HOST_SELECTION.atLaunch()
      }
      // None while a launch is known to fail to move there: releasing would hit the same limit.
      return antigravityBillingAccountId(
        chatAuth,
        AGY_HOST_SELECTION.target(),
        isAntigravityHostAccountHome(record.accountHome)
      )
    },
    /** Pre-fix `~/.gemini` cuts recorded no `accountId` when no Google account was saved; switching
     *  to an API key or Agent Platform definitely moves them off that exhausted Google login. */
    legacyHitAccountId: (
      record: AgentSessionRecord,
      home: AgentSessionAccountHome
    ): string | undefined =>
      onHostAgy(record) &&
      isAntigravityHostAccountHome(home) &&
      savedChatAuthOverridesAgyHost(readChatAuth())
        ? ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
        : undefined,
    accountLabel: (provider: string, accountId: string): string | undefined =>
      provider === 'antigravity' ? antigravityBillingAccountLabel(accountId) : undefined,
    subscribeAccounts: (changed: () => void): (() => void) => {
      const stopSelection = AGY_HOST_SELECTION.onChanged((committed) => {
        if (committed()) {
          changed()
        }
      })
      const stopAuth = onAntigravityChatAuthChanged(changed)
      return () => {
        stopSelection()
        stopAuth()
      }
    },
    /** Part of the attribution witness: a new selection or sign-in method re-attributes holds. */
    witness: (provider: string): string =>
      provider === 'antigravity'
        ? `:${AGY_HOST_SELECTION.target() ?? ''}:${authWitness(readChatAuth())}`
        : ''
  }
}

export const AGY_USAGE_LIMIT_ACCOUNTS = agyUsageLimitAccounts()
