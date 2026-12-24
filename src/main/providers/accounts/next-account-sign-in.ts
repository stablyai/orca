import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeLaunchDestinationHome } from '../../claude/structured/launch/claude-launch-destination-home'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import { hasClaudeSetupToken } from '../../claude-accounts/sign-in/claude-setup-token-settings'
import { claudeSetupTokenAge } from '../../../shared/agent-accounts/claude/claude-setup-token'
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

type CandidateLogin = { home: string; covered: boolean; checkLogin?: () => Promise<boolean> }
type LoginEvidenceEntry = {
  checkedAt: number
  login: Promise<CandidateLogin>
  signedIn?: Promise<boolean>
  canonicalHome?: Promise<string | null>
  canonicalProjects?: Promise<string | null>
}
export type CandidateLoginEvidence = {
  home: string
  covered: boolean
  checkLogin?: () => Promise<boolean>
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
): Promise<boolean> {
  try {
    const home = await codexHomes.readHostOwnership(account.managedHomePath, account.id)
    const auth = home && (await readFile(join(home, 'auth.json'), 'utf8'))
    return Boolean(
      auth &&
      hasStoredCodexSubscription(auth) &&
      codexAuthMatchesManagedAccount(auth, account, null) &&
      !codexLoginLongDead(auth, now)
    )
  } catch {
    return false
  }
}

function codexLoginLongDead(auth: string, now: number): boolean {
  const expiresAt = readCodexJwtExpiryMs(JSON.parse(auth).tokens.access_token)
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
  let systemLogin: ReturnType<typeof readIdentity> | undefined
  let systemCredentials: Promise<boolean> | undefined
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
      return { home: profileHome, covered: false }
    }
    const checkLogin = () =>
      readClaudeOAuthCredentials({
        credentialsFileConfigDir: home,
        keychainConfigDir: login ? home : systemKeychainHome,
        unsuffixedKeychainFallback: !login
      }).then((credential) => {
        // Claude can't renew once its refresh token and any access token are past their stored expiry.
        const now = Date.now()
        const lapsed =
          (credential.refreshTokenExpiresAt ?? Infinity) <= now &&
          (!credential.token || (credential.accessTokenExpiresAt ?? Infinity) <= now)
        return !lapsed && Boolean(credential.token || credential.hasRefreshableCredentials)
      })
    return {
      home,
      covered: !login,
      checkLogin: login ? checkLogin : () => (systemCredentials ??= checkLogin())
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
    checkLogin: check
      ? () =>
          (entry.signedIn ??= check().catch((error) => {
            entry.signedIn = undefined
            throw error
          }))
      : undefined,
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
