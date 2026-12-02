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
import { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../../codex-accounts/credentials/managed-codex-auth-readiness'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

const codexHomes = new CodexManagedHomePath()

export async function hasCodexSubscription(account: CodexManagedAccount): Promise<boolean> {
  try {
    const home = await codexHomes.readHostOwnership(account.managedHomePath, account.id)
    const auth = home && (await readFile(join(home, 'auth.json'), 'utf8'))
    const login = auth && hasStoredCodexSubscription(auth) ? readCodexAuthIdentity(auth) : null
    return account.providerAccountId
      ? login?.providerAccountId === account.providerAccountId
      : login?.email?.toLowerCase() === account.email.toLowerCase()
  } catch {
    return false
  }
}

export function claudeRecoveryLogin(
  router: NonNullable<ReturnType<typeof getClaudeProfileRouter>>,
  launchEnv: NodeJS.ProcessEnv
) {
  const system = router.systemDefaultHome()
  const systemHome = claudeLaunchDestinationHome(
    { provenance: 'system', configDir: system },
    launchEnv,
    system
  )
  const readIdentity = async (home: string) =>
    readClaudeFolderLoginAsync(await claudeStateFileAsync(home, router.userHome))
  let systemLogin: ReturnType<typeof readIdentity> | undefined
  let systemCredentials: Promise<boolean> | undefined
  return async (account: ClaudeManagedAccount) => {
    const profileHome = router.accountHome(account.id)
    const login = await readIdentity(profileHome)
    const home = login ? profileHome : systemHome
    const identity = login ?? (await (systemLogin ??= readIdentity(systemHome)))
    if (!identity || !isSameClaudeLogin(identity, account)) {
      return { home: profileHome, covered: false }
    }
    const checkLogin = () =>
      readClaudeOAuthCredentials({
        credentialsFileConfigDir: home,
        keychainConfigDir: login ? home : router.userConfigDir(),
        unsuffixedKeychainFallback: !login
      }).then((credential) => Boolean(credential.token || credential.hasRefreshableCredentials))
    return {
      home,
      covered: !login,
      checkLogin: login ? checkLogin : () => (systemCredentials ??= checkLogin())
    }
  }
}
