import { createHash } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import type { ResolvedAntigravityAccountProxy } from './antigravity-account-proxy-env'
import { writeAntigravityChatSettings } from './antigravity-chat-account'
import {
  AGY_HOME_SKILL_FOLDERS,
  antigravityUserHome,
  copyAntigravityUserRules,
  linkAntigravityUserSkills
} from './antigravity-chat-user-skills'
import { antigravityLoginMatches } from './native-account-login-view'
import type { StoredAntigravityAccount } from './native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { readAntigravityCredentialFile } from './native-file-credentials'

export { readAntigravityCredentialFile }
export {
  hydrateAntigravityUsageProbeHome,
  removeAntigravityIsolatedProfile,
  resolveAntigravityLaunchRoute,
  syncRefreshedAntigravityUsageProbeToken
} from './antigravity-isolated-launch-route'

export const ANTIGRAVITY_ISOLATED_ACCOUNTS_DIR = 'antigravity-accounts' as const
export const ANTIGRAVITY_ISOLATED_PROFILES_DIR = 'profiles' as const
export const ANTIGRAVITY_SIGN_IN_STAGING_DIR = 'sign-in-staging' as const
export const ANTIGRAVITY_ISOLATED_TOKEN_FILENAME = 'antigravity-oauth-token' as const
export const ANTIGRAVITY_USAGE_CLI_DIR = 'antigravity-cli' as const
export const ANTIGRAVITY_ISOLATED_SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 22' as const

const STRICT_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ISOLATED_PROFILE_FOLDER_PATTERN =
  /^acct-(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|h-[0-9a-f]{32})$/

export type AntigravityAccountLaunchRoute =
  | { kind: 'non-google-override' }
  | {
      kind: 'isolated-saved'
      accountId: string
      profileDir: string
      pinnedByBotId: string | null
      proxy: ResolvedAntigravityAccountProxy | null
    }
  | {
      /** Pre-Phase-2 existing ~/.gemini conversation with non-empty providerHandleChain. */
      kind: 'legacy-host-saved'
      accountId: string
      hostHome: string
      proxy: ResolvedAntigravityAccountProxy | null
    }
  | {
      /** Unsaved direct host login (vault.selectedAccountId === null and not bot-pinned). */
      kind: 'host-direct'
      hostHome: string
    }
  | {
      /** Fail-Closed refusal before spawn. */
      kind: 'refused'
      reason: 'pinnedAccountMissing' | 'invalidAccountProxy'
      message: string
    }

/** Deterministic, path-traversal-proof folder name for a saved Antigravity account. */
export function antigravityProfileFolderName(accountId: string): string {
  if (!accountId || accountId.length > 128) {
    throw new Error('Invalid Antigravity account ID.')
  }
  if (STRICT_UUID_PATTERN.test(accountId)) {
    return `acct-${accountId}`
  }
  const digest = createHash('sha256').update(accountId).digest('hex').slice(0, 32)
  return `acct-h-${digest}`
}

export function antigravityIsolatedProfilesRoot(stateDirectory: string): string {
  return join(stateDirectory, ANTIGRAVITY_ISOLATED_ACCOUNTS_DIR, ANTIGRAVITY_ISOLATED_PROFILES_DIR)
}

export function antigravitySignInStagingRoot(stateDirectory: string): string {
  return join(stateDirectory, ANTIGRAVITY_ISOLATED_ACCOUNTS_DIR, ANTIGRAVITY_SIGN_IN_STAGING_DIR)
}

export function antigravityIsolatedProfileDir(stateDirectory: string, accountId: string): string {
  return join(
    antigravityIsolatedProfilesRoot(stateDirectory),
    antigravityProfileFolderName(accountId)
  )
}

export function antigravityIsolatedProfileAccountHome(
  stateDirectory: string,
  accountId: string
): AgentSessionAccountHome {
  return {
    variable: 'GEMINI_HOME',
    path: antigravityIsolatedProfileDir(stateDirectory, accountId)
  }
}

export function antigravityIsolatedAcpTokenPath(profileDir: string): string {
  return join(profileDir, ANTIGRAVITY_ACP_HOME, ANTIGRAVITY_ISOLATED_TOKEN_FILENAME)
}

export function antigravityIsolatedUsageHomePath(profileDir: string): string {
  return join(profileDir, 'usage-home')
}

export function antigravityIsolatedUsageTokenPath(usageHomePath: string): string {
  return join(
    usageHomePath,
    '.gemini',
    ANTIGRAVITY_USAGE_CLI_DIR,
    ANTIGRAVITY_ISOLATED_TOKEN_FILENAME
  )
}

function normalizedTailSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean)
}

/** True iff `path` is a canonical per-account isolated profile directory. */
export function isAntigravityIsolatedProfileHomePath(path: string): boolean {
  const segments = normalizedTailSegments(path)
  if (segments.length < 3) {
    return false
  }
  const [accountsDir, profilesDir, folder] = segments.slice(-3)
  return (
    accountsDir === ANTIGRAVITY_ISOLATED_ACCOUNTS_DIR &&
    profilesDir === ANTIGRAVITY_ISOLATED_PROFILES_DIR &&
    folder !== undefined &&
    ISOLATED_PROFILE_FOLDER_PATTERN.test(folder)
  )
}

export function isAntigravityIsolatedProfileHome(home: AgentSessionAccountHome): boolean {
  return (
    isLegacyAgentSessionAccountHome(home) &&
    home.variable === 'GEMINI_HOME' &&
    isAntigravityIsolatedProfileHomePath(home.path)
  )
}

/** Extracts the saved account ID from an isolated profile home (O(1) for UUID, matched for hashed IDs). */
export function antigravityAccountIdFromIsolatedHomePath(
  path: string,
  accounts?: readonly { id: string }[]
): string | null {
  if (!isAntigravityIsolatedProfileHomePath(path)) {
    return null
  }
  const folder = normalizedTailSegments(path).at(-1)
  if (!folder) {
    return null
  }
  const uuidCandidate = folder.slice('acct-'.length)
  if (STRICT_UUID_PATTERN.test(uuidCandidate)) {
    return uuidCandidate
  }
  if (accounts) {
    const matched = accounts.find((account) => antigravityProfileFolderName(account.id) === folder)
    return matched?.id ?? null
  }
  return null
}

export function antigravityAccountIdFromIsolatedHome(
  home: AgentSessionAccountHome,
  accounts?: readonly { id: string }[]
): string | null {
  if (!isLegacyAgentSessionAccountHome(home) || home.variable !== 'GEMINI_HOME') {
    return null
  }
  return antigravityAccountIdFromIsolatedHomePath(home.path, accounts)
}

/** Env overlay forcing agy 1.5.5+ and 1.5.16+ to use file token storage under `profileDir` only. */
export function antigravityIsolatedFileStorageEnv(profileDir: string): Record<string, string> {
  return {
    GEMINI_HOME: profileDir,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_ACP_FORCE_FILE_STORAGE: '1',
    SSH_CONNECTION: ANTIGRAVITY_ISOLATED_SSH_CONNECTION,
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  }
}

export async function ensurePrivateRealDirectory(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: 0o700 })
  const info = await lstat(dirPath)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Antigravity isolated profile directory is not a regular directory.')
  }
}

/** Decides whether a disk token is strictly fresher and still belongs to `account` (anti-串号). */
export function pickFresherMatchingCredential(
  account: StoredAntigravityAccount,
  diskContents: string | null,
  parseCredential: (contents: string) => AntigravityNativeCredential
): { credentialContents: string; absorbedFromDisk: boolean } {
  if (!diskContents) {
    return { credentialContents: account.credentials, absorbedFromDisk: false }
  }
  try {
    const vaultCred = parseCredential(account.credentials)
    const diskCred = parseCredential(diskContents)
    const sameAccount = antigravityLoginMatches(account, diskCred, parseCredential)
    const diskExpiry = diskCred.accessTokenExpiresAt ?? 0
    const vaultExpiry = vaultCred.accessTokenExpiresAt ?? 0
    if (sameAccount && diskContents !== account.credentials && diskExpiry > vaultExpiry) {
      return { credentialContents: diskCred.contents, absorbedFromDisk: true }
    }
  } catch {
    // Corrupted or unparseable disk token is always overwritten from the encrypted vault.
  }
  return { credentialContents: account.credentials, absorbedFromDisk: false }
}

/** Serialized token hydration + settings + skills/rules prep for one isolated account profile. */
export async function hydrateAntigravityIsolatedProfile(input: {
  profileDir: string
  account: StoredAntigravityAccount
  auth: AntigravityChatAuthConfig
  env: Readonly<Record<string, string>>
  role?: 'chat' | 'naming'
  assertCurrent?: () => void
  parseCredential?: (contents: string) => AntigravityNativeCredential
  syncRefreshedCredential?: (accountId: string, contents: string) => Promise<void>
}): Promise<{ tokenPath: string; absorbedFromDisk: boolean }> {
  const {
    profileDir,
    account,
    auth,
    env,
    role = 'chat',
    assertCurrent,
    parseCredential = parseAntigravityNativeCredential,
    syncRefreshedCredential
  } = input
  const acpDir = join(profileDir, ANTIGRAVITY_ACP_HOME)
  const tokenPath = antigravityIsolatedAcpTokenPath(profileDir)
  let absorbedFromDisk = false

  await inCredentialFileOrder(`${tokenPath}.mutation`, async () => {
    await ensurePrivateRealDirectory(profileDir)
    await ensurePrivateRealDirectory(acpDir)
    assertCurrent?.()

    let diskContents: string | null = null
    try {
      diskContents = await readAntigravityCredentialFile(tokenPath)
    } catch {
      // Unreadable or unsafe file permissions on disk: overwrite cleanly from vault.
      diskContents = null
    }
    const picked = pickFresherMatchingCredential(account, diskContents, parseCredential)
    absorbedFromDisk = picked.absorbedFromDisk
    if (picked.absorbedFromDisk) {
      await syncRefreshedCredential?.(account.id, picked.credentialContents).catch(() => undefined)
    } else if (diskContents !== account.credentials) {
      await writeCredentialFileAtomic(
        tokenPath,
        Buffer.from(account.credentials, 'utf8'),
        undefined,
        true
      )
    }
    assertCurrent?.()
    await writeAntigravityChatSettings(profileDir, auth, env, assertCurrent)
  })

  if (role === 'chat') {
    const user = antigravityUserHome(env)
    await linkAntigravityUserSkills(profileDir, user, process.platform, AGY_HOME_SKILL_FOLDERS)
    await copyAntigravityUserRules(profileDir, user)
  }

  return { tokenPath, absorbedFromDisk }
}
