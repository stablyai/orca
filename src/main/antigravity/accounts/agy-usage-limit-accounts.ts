// What a usage-limited Antigravity chat's hold needs about agy's saved accounts and chat sign-in
// method: what billing identity a start would launch on now, its label, and word when it changes.

import { resolveAntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { UsageLimitAccountLabel } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-types'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectLoginBootId,
  agyDirectLoginRevision,
  onAgyDirectLoginChanged
} from '../login/agy-direct-login-revision'
import { followAgyLoginChanges } from '../login/agy-login-change-watch'
import {
  onAntigravityChatAuthChanged,
  savedChatAuthOverridesAgyHost
} from '../chat/antigravity-chat-route'
import { isAntigravityHostAccountHome } from '../acp/antigravity-host-acp'

export const ANTIGRAVITY_AUTH_ACCOUNT_IDS = {
  oauthPersonal: 'auth:oauth-personal',
  oauthBusiness: 'auth:oauth-business',
  geminiApiKey: 'auth:gemini-api-key',
  agentPlatform: 'auth:agent-platform'
} as const

const BUSINESS_PREFIX = `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:`
const DIRECT_BOOT_MARKER = ':boot:'
const GEMINI_ENTERPRISE: UsageLimitAccountLabel = {
  label: 'Gemini Enterprise',
  method: 'oauth-business'
}

type DirectBase =
  | typeof ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
  | typeof ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness

const DIRECT_BASES: readonly DirectBase[] = [
  ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
  ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness
]

const onHostAgy = (record: Pick<AgentSessionRecord, 'provider' | 'location'>): boolean =>
  record.provider === 'antigravity' && record.location.wslDistro === null

function directLoginBillingAccountId(
  base: DirectBase,
  loginRevision: number,
  bootId: string
): string {
  return loginRevision > 0 ? `${base}${DIRECT_BOOT_MARKER}${bootId}:${loginRevision}` : base
}

function parseDirectLoginAccountId(
  accountId: string
): { base: DirectBase; bootId: string | null } | null {
  for (const base of DIRECT_BASES) {
    if (accountId === base) {
      return { base, bootId: null }
    }
    const bootPrefix = `${base}${DIRECT_BOOT_MARKER}`
    if (accountId.startsWith(bootPrefix)) {
      const rest = accountId.slice(bootPrefix.length)
      const sep = rest.indexOf(':')
      return { base, bootId: sep > 0 ? rest.slice(0, sep) : null }
    }
  }
  return null
}

/** Normalizes a persisted direct-login hit ID from an earlier Orca boot (or pre-fix bare ID) to
 *  the current boot's baseline (`auth:oauth-personal` / `auth:oauth-business`) so a host restart
 *  never falsely releases a valid quota hold, while any subsequent switch in this boot produces a
 *  fresh `:boot:<bootId>:<rev>` ID that cannot collide with prior boots. */
export function normalizeAntigravityHitAccountId(
  accountId: string,
  currentBootId = agyDirectLoginBootId()
): string {
  const parsed = parseDirectLoginAccountId(accountId)
  if (!parsed) {
    return accountId
  }
  return parsed.bootId === currentBootId ? accountId : parsed.base
}

/** True when `accountId` names the current unselected personal Google login (not an older
 *  direct-login revision in this boot or a non-personal auth method). */
export function isCurrentDirectPersonalAgyAccountId(
  accountId: string | undefined,
  directLoginRevision = agyDirectLoginRevision(),
  bootId = agyDirectLoginBootId()
): boolean {
  if (accountId === undefined) {
    return false
  }
  const parsed = parseDirectLoginAccountId(accountId)
  if (
    parsed?.base !== ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal ||
    (accountId !== ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal && parsed.bootId === null)
  ) {
    return false
  }
  return (
    normalizeAntigravityHitAccountId(accountId, bootId) ===
    directLoginBillingAccountId(
      ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
      directLoginRevision,
      bootId
    )
  )
}

/** Billing/auth identity for an Antigravity launch: distinguishes saved Google accounts, direct
 *  host `agy` logins, and sign-in methods (`gemini-api-key`, `agent-platform`, `oauth-business`,
 *  `oauth-personal`) within the same account home. `savedAccountId === null` means the Google
 *  selection is unknown or stuck. */
export function antigravityBillingAccountId(
  savedChatAuth: unknown,
  savedAccountId: string | null | undefined,
  onAgyHostHome: boolean,
  directLoginRevision = agyDirectLoginRevision(),
  bootId = agyDirectLoginBootId()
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
      : directLoginBillingAccountId(
          ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness,
          directLoginRevision,
          bootId
        )
  }
  return (
    savedAccountId ||
    directLoginBillingAccountId(
      ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
      directLoginRevision,
      bootId
    )
  )
}

/** Label for a billing/auth identity when a chat moves onto an account still out of quota. */
export function antigravityBillingAccountLabel(
  accountId: string
): UsageLimitAccountLabel | undefined {
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey) {
    return { label: 'Gemini API key', method: 'gemini-api-key' }
  }
  if (accountId === ANTIGRAVITY_AUTH_ACCOUNT_IDS.agentPlatform) {
    return { label: 'Google Agent Platform', method: 'agent-platform' }
  }
  const direct = parseDirectLoginAccountId(accountId)
  if (direct?.base === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal) {
    return { label: 'Google account', method: 'oauth-personal' }
  }
  if (direct?.base === ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness) {
    return GEMINI_ENTERPRISE
  }
  const business = accountId.startsWith(BUSINESS_PREFIX)
  const label = AGY_HOST_SELECTION.label(
    business ? accountId.slice(BUSINESS_PREFIX.length) : accountId
  )
  return label !== null ? { label } : business ? GEMINI_ENTERPRISE : undefined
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
  let hasLimitedAntigravity = false
  let loginWatch: { release: () => void } | null = null
  const follow = options?.followLoginChanges ?? followAgyLoginChanges
  const releaseLoginWatch = (): void => {
    loginWatch?.release()
    loginWatch = null
  }
  const syncLoginWatch = (): void => {
    // Only watch agy's login stores while a host Antigravity chat is actively blocked on agy's
    // own Google login (not API key / Agent Platform and not an Orca-selected saved account).
    const shouldWatch =
      hasLimitedAntigravity &&
      !savedChatAuthOverridesAgyHost(readChatAuth()) &&
      !AGY_HOST_SELECTION.current()
    if (shouldWatch && !loginWatch) {
      loginWatch = follow(() => {})
    } else if (!shouldWatch && loginWatch) {
      releaseLoginWatch()
    }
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
    normalizeHitAccountId: (provider: string, accountId: string): string =>
      provider === 'antigravity' ? normalizeAntigravityHitAccountId(accountId) : accountId,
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
    accountLabel: (provider: string, accountId: string): UsageLimitAccountLabel | undefined =>
      provider === 'antigravity' ? antigravityBillingAccountLabel(accountId) : undefined,
    setUsageLimitedProviders: (providers: ReadonlySet<string>): void => {
      hasLimitedAntigravity = providers.has('antigravity')
      syncLoginWatch()
    },
    subscribeAccounts: (changed: () => void): (() => void) => {
      const stopSelection = AGY_HOST_SELECTION.onChanged((committed) => {
        if (committed()) {
          syncLoginWatch()
          changed()
        }
      })
      const stopAuth = onAntigravityChatAuthChanged(() => {
        syncLoginWatch()
        changed()
      })
      const stopDirectLogin = onAgyDirectLoginChanged((event) => {
        if (!event.skipIdleRestart) {
          options?.onDirectLoginChanged?.()
        }
        changed()
      })
      return () => {
        hasLimitedAntigravity = false
        releaseLoginWatch()
        stopSelection()
        stopAuth()
        stopDirectLogin()
      }
    },
    /** Part of the attribution witness: a new selection, direct login, or sign-in method re-attributes holds. */
    witness: (provider: string): string =>
      provider === 'antigravity'
        ? `:${AGY_HOST_SELECTION.target() ?? ''}:${authWitness(readChatAuth())}:${agyDirectLoginBootId()}:${agyDirectLoginRevision()}`
        : ''
  }
}
