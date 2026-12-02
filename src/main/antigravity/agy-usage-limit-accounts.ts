// What a usage-limited Antigravity chat's hold needs about agy's saved accounts and chat sign-in
// method: what billing identity a start would launch on now, its label, and word when it changes.

import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { agyDirectLoginRevision, onAgyDirectLoginChanged } from './agy-direct-login-revision'
import { followAgyLoginChanges } from './agy-login-change-watch'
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
const DIRECT_LOGIN_SEPARATOR = ':login:'

function directLoginBillingAccountId(
  base:
    | typeof ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
    | typeof ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness,
  loginRevision: number
): string {
  return loginRevision > 0 ? `${base}${DIRECT_LOGIN_SEPARATOR}${loginRevision}` : base
}

const onHostAgy = (record: Pick<AgentSessionRecord, 'provider' | 'location'>): boolean =>
  record.provider === 'antigravity' && record.location.wslDistro === null

/** Billing/auth identity for an Antigravity launch: distinguishes saved Google accounts and
 *  sign-in methods (`gemini-api-key`, `agent-platform`, `oauth-business`, `oauth-personal`) within
 *  the same account home. `savedAccountId === null` means the Google selection is unknown or stuck. */
export function antigravityBillingAccountId(
  savedChatAuth: unknown,
  savedAccountId: string | null | undefined,
  onAgyHostHome: boolean,
  directLoginRevision = agyDirectLoginRevision()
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
      : directLoginBillingAccountId(ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness, directLoginRevision)
  }
  return (
    savedAccountId ||
    directLoginBillingAccountId(ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal, directLoginRevision)
  )
}

/** Label for a billing/auth identity when a chat moves onto an account still out of quota. */
export function antigravityBillingAccountLabel(accountId: string): string | undefined {
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey) {
    return 'Gemini API key'
  }
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.agentPlatform) {
    return 'Google Agent Platform'
  }
  if (
    accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal ||
    accountId.startsWith(`${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal}${DIRECT_LOGIN_SEPARATOR}`)
  ) {
    return 'Google account'
  }
  if (
    accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness ||
    accountId.startsWith(`${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}${DIRECT_LOGIN_SEPARATOR}`)
  ) {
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

export function agyUsageLimitAccounts(
  readChatAuth: () => unknown = () => undefined,
  options?: {
    onDirectLoginChanged?: () => void
    followLoginChanges?: typeof followAgyLoginChanges
  }
) {
  let loginWatch: { release: () => void } | null = null
  const follow = options?.followLoginChanges ?? followAgyLoginChanges
  const releaseLoginWatch = (): void => {
    loginWatch?.release()
    loginWatch = null
  }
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
     *  to an API key, Agent Platform, or a new direct agy login moves them off that exhausted login. */
    legacyHitAccountId: (
      record: AgentSessionRecord,
      home: AgentSessionAccountHome
    ): string | undefined =>
      onHostAgy(record) &&
      isAntigravityHostAccountHome(home) &&
      (savedChatAuthOverridesAgyHost(readChatAuth()) || agyDirectLoginRevision() > 0)
        ? ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
        : undefined,
    accountLabel: (provider: string, accountId: string): string | undefined =>
      provider === 'antigravity' ? antigravityBillingAccountLabel(accountId) : undefined,
    /** Watch agy's stored login only while at least one open Antigravity chat is usage-limited. */
    setUsageLimitedProviders: (providers: ReadonlySet<string>): void => {
      const watch = providers.has('antigravity')
      if (watch && !loginWatch) {
        loginWatch = follow(() => {})
      } else if (!watch && loginWatch) {
        releaseLoginWatch()
      }
    },
    subscribeAccounts: (changed: () => void): (() => void) => {
      const stopSelection = AGY_HOST_SELECTION.onChanged((committed) => {
        if (committed()) {
          changed()
        }
      })
      const stopAuth = onAntigravityChatAuthChanged(changed)
      const stopDirectLogin = onAgyDirectLoginChanged(() => {
        options?.onDirectLoginChanged?.()
        changed()
      })
      return () => {
        releaseLoginWatch()
        stopSelection()
        stopAuth()
        stopDirectLogin()
      }
    },
    /** Part of the attribution witness: a new selection, direct login, or sign-in method re-attributes holds. */
    witness: (provider: string): string =>
      provider === 'antigravity'
        ? `:${AGY_HOST_SELECTION.target() ?? ''}:${authWitness(readChatAuth())}:${agyDirectLoginRevision()}`
        : ''
  }
}

export const AGY_USAGE_LIMIT_ACCOUNTS = agyUsageLimitAccounts()
