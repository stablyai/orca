import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '#shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeLaunchDestinationHome } from '../../claude/structured/launch/claude-launch-destination-home'
import {
  claudeStateFileAsync,
  claudeStateLogin,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import { hasClaudeSetupToken } from '../../claude-accounts/sign-in/claude-setup-token-settings'
import { claudeSetupTokenAge } from '#shared/agent-accounts/claude/claude-setup-token'
import { readClaudeStateObjectAsync } from '../../claude-accounts/sign-in/claude-state-login'
import { isClaudeFolderLoginForAccount } from '../../claude-accounts/selection/observed-claude-managed-login'
import { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import {
  codexAuthMatchesManagedAccount,
  readCodexJwtExpiryMs
} from '../../codex-accounts/credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../../codex-accounts/credentials/managed-codex-auth-readiness'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { canonicalPath } from './account-recovery-history'

const LOGIN_EVIDENCE_TTL_MS = 30_000
// Heuristic for automatic selection, not proof of logout: a refresh token rarely outlives months
// unused, and the margin keeps a recently lapsed (still renewable) login eligible.
const CODEX_LOGIN_DEAD_AFTER_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000
const MAX_LOGIN_EVIDENCE = 128

/** `undefined` when the saved login could not be read. */
export type LoginCheck = () => Promise<boolean | undefined>
type CandidateLogin = { home: string; covered: boolean; checkLogin: LoginCheck }
type LoginEvidenceEntry = {
  checkedAt: number
  login: Promise<CandidateLogin>
  signedIn?: ReturnType<LoginCheck>
  canonicalHome?: Promise<string | null>
  canonicalProjects?: Promise<string | null>
}
export type CandidateLoginEvidence = {
  home: string
  covered: boolean
  checkLogin: LoginCheck
  canonicalHome: () => Promise<string | null>
  canonicalProjects: () => Promise<string | null>
  invalidate: () => void
}

const claudeLoginEvidence = new WeakMap<object, Map<string, LoginEvidenceEntry>>()
const codexLoginEvidence = new Map<string, LoginEvidenceEntry>()
const codexHomes = new CodexManagedHomePath()

export async function hasCodexSubscription(
  account: CodexManagedAccount,
  now: number
): ReturnType<LoginCheck> {
  try {
    const verdict = await codexHomes.readHostVerdict(account.managedHomePath, account.id)
    if (verdict.kind !== 'owned') {
      return verdict.kind === 'untrusted' ? false : undefined
    }
    const auth = await readFile(join(verdict.homePath, 'auth.json'), 'utf8')
    // Throws on a partly written file, which proves no sign-out.
    const { tokens } = JSON.parse(auth)
    return (
      hasStoredCodexSubscription(auth) &&
      codexAuthMatchesManagedAccount(auth, account, null) &&
      !codexLoginLongDead(tokens.access_token, now)
    )
  } catch (error) {
    return isDefinitiveAbsence(error) ? false : undefined
  }
}

function codexLoginLongDead(accessToken: string, now: number): boolean {
  const expiresAt = readCodexJwtExpiryMs(accessToken)
  return expiresAt !== null && expiresAt <= now - CODEX_LOGIN_DEAD_AFTER_EXPIRY_MS
}

export function claudeRecoveryLogin(
  router: NonNullable<ReturnType<typeof getClaudeProfileRouter>>,
  launchEnv: NodeJS.ProcessEnv
) {
  const system = router.systemDefaultHome()
  const systemKeychainHome = claudeLaunchDestinationHome(
    { provenance: 'system', configDir: system },
    launchEnv,
    router.userConfigDir()
  )
  const systemHome = systemKeychainHome ?? system
  const readIdentity = async (home: string) =>
    readClaudeFolderLoginAsync(await claudeStateFileAsync(home, router.userHome))
  // An unreadable or partly written state file proves no sign-out.
  const lacksIdentity = async (home: string) => {
    const state = await readClaudeStateObjectAsync(
      await claudeStateFileAsync(home, router.userHome)
    )
    return (
      state.kind === 'absent' ||
      (state.kind === 'parsed' && state.value !== null && !claudeStateLogin(state.value))
    )
  }
  let systemLogin: ReturnType<typeof readIdentity> | undefined
  let systemCredentials: ReturnType<LoginCheck> | undefined
  return async (account: ClaudeManagedAccount) => {
    const profileHome = router.accountHome(account.id)
    const { setupTokenAddedAt } = account
    if (setupTokenAddedAt) {
      return {
        home: profileHome,
        covered: false,
        checkLogin: async () =>
          claudeSetupTokenAge(setupTokenAddedAt) !== 'expired' &&
          (await hasClaudeSetupToken(profileHome))
      }
    }
    const login = await readIdentity(profileHome)
    const home = login ? profileHome : systemHome
    const identity = login ?? (await (systemLogin ??= readIdentity(systemHome)))
    const matches = login
      ? isClaudeFolderLoginForAccount(router.savedAccounts(), account, login)
      : Boolean(identity && isSameClaudeLogin(identity, account))
    if (!matches) {
      const checkLogin: LoginCheck = async () =>
        login ||
        ((await lacksIdentity(profileHome)) && (identity || (await lacksIdentity(systemHome))))
          ? false
          : undefined
      return { home: profileHome, covered: false, checkLogin }
    }
    const checkLogin: LoginCheck = () =>
      readClaudeOAuthCredentials({
        credentialsFileConfigDir: home,
        keychainConfigDir: login ? home : systemKeychainHome,
        unsuffixedKeychainFallback: !login,
        // Also reports a store that could not be read beside a lapsed login.
        forRenewalCheck: true
      }).then((credential) => {
        // Claude can't renew once its refresh token and any access token are past their stored expiry.
        const now = Date.now()
        const lapsed =
          (credential.refreshTokenExpiresAt ?? Infinity) <= now &&
          (!credential.token || (credential.accessTokenExpiresAt ?? Infinity) <= now)
        if (!lapsed && (credential.token || credential.hasRefreshableCredentials)) {
          return true
        }
        return credential.unavailable ? undefined : false
      })
    return {
      home,
      covered: !login,
      checkLogin: login
        ? checkLogin
        : async () => {
            const signedIn = await (systemCredentials ??= checkLogin())
            return signedIn === false && !(await lacksIdentity(profileHome)) ? undefined : signedIn
          }
    }
  }
}

function loginEvidenceKey(
  account: ClaudeManagedAccount | CodexManagedAccount,
  launchEnv: NodeJS.ProcessEnv
): string {
  return 'managedAuthPath' in account
    ? JSON.stringify([
        account.id,
        account.email,
        account.managedAuthPath,
        account.updatedAt,
        account.lastAuthenticatedAt,
        launchEnv.CLAUDE_CONFIG_DIR?.trim() ?? ''
      ])
    : JSON.stringify([
        account.id,
        account.email,
        account.managedHomePath,
        account.providerAccountId ?? '',
        account.workspaceAccountId ?? '',
        account.updatedAt,
        account.lastAuthenticatedAt
      ])
}

function getLoginEvidenceEntry(
  cache: Map<string, LoginEvidenceEntry>,
  key: string,
  now: number,
  load: () => Promise<CandidateLogin>
): LoginEvidenceEntry {
  const existing = cache.get(key)
  if (existing && now >= existing.checkedAt && now - existing.checkedAt < LOGIN_EVIDENCE_TTL_MS) {
    return existing
  }
  if (existing) {
    cache.delete(key)
  }
  if (cache.size >= MAX_LOGIN_EVIDENCE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  const entry: LoginEvidenceEntry = {
    checkedAt: now,
    login: load().catch((error) => {
      if (cache.get(key) === entry) {
        cache.delete(key)
      }
      throw error
    })
  }
  cache.set(key, entry)
  return entry
}

function evidenceCacheFor(
  account: ClaudeManagedAccount | CodexManagedAccount,
  router: ReturnType<typeof getClaudeProfileRouter>
): Map<string, LoginEvidenceEntry> | undefined {
  if ('managedHomePath' in account) {
    return codexLoginEvidence
  }
  if (!router) {
    return undefined
  }
  let map = claudeLoginEvidence.get(router)
  if (!map) {
    map = new Map()
    claudeLoginEvidence.set(router, map)
  }
  return map
}

export async function resolveCandidateLogin(input: {
  account: ClaudeManagedAccount | CodexManagedAccount
  router: ReturnType<typeof getClaudeProfileRouter>
  launchEnv: NodeJS.ProcessEnv
  readClaudeLogin?: ReturnType<typeof claudeRecoveryLogin>
  resolveHome: (path: string) => Promise<string | null>
  now: number
  reuseEvidence: boolean
}): Promise<CandidateLoginEvidence | undefined> {
  const { account, router, launchEnv, readClaudeLogin, resolveHome, now, reuseEvidence } = input
  const load = async (): Promise<CandidateLogin | undefined> =>
    'managedHomePath' in account
      ? {
          home: account.managedHomePath,
          covered: false,
          checkLogin: () => hasCodexSubscription(account, now)
        }
      : await readClaudeLogin?.(account)

  const cache = reuseEvidence ? evidenceCacheFor(account, router) : undefined
  if (!cache || (!('managedHomePath' in account) && !readClaudeLogin)) {
    const login = await load()
    if (!login) {
      return undefined
    }
    return {
      home: login.home,
      covered: login.covered,
      checkLogin: login.checkLogin,
      canonicalHome: () => resolveHome(login.home),
      canonicalProjects: () => resolveHome(join(login.home, 'projects')),
      invalidate: () => {}
    }
  }

  const key = loginEvidenceKey(account, launchEnv)
  const entry = getLoginEvidenceEntry(cache, key, now, async () => {
    const login = await load()
    if (!login) {
      throw new Error('Claude profile router unavailable')
    }
    return login
  })
  const login = await entry.login
  const check = login.checkLogin
  return {
    home: login.home,
    covered: login.covered,
    checkLogin: () =>
      (entry.signedIn ??= check().catch((error) => {
        entry.signedIn = undefined
        throw error
      })),
    canonicalHome: () => (entry.canonicalHome ??= canonicalPath(login.home)),
    canonicalProjects: () =>
      (entry.canonicalProjects ??= canonicalPath(join(login.home, 'projects'))),
    invalidate: () => {
      if (cache.get(key) === entry) {
        cache.delete(key)
      }
    }
  }
}
