import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import { resolveStoredAntigravityAccountProxy } from './antigravity-account-proxy-env'
import {
  ANTIGRAVITY_USAGE_CLI_DIR,
  antigravityIsolatedProfileDir,
  antigravityIsolatedUsageHomePath,
  antigravityIsolatedUsageTokenPath,
  ensurePrivateRealDirectory,
  pickFresherMatchingCredential,
  readAntigravityCredentialFile,
  type AntigravityAccountLaunchRoute
} from './antigravity-isolated-profile'
import type { StoredAntigravityAccount } from './native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'

/** Materializes `<profileDir>/usage-home/.gemini/antigravity-cli/antigravity-oauth-token` for isolated `/usage` probes. */
export async function hydrateAntigravityUsageProbeHome(input: {
  profileDir: string
  account: StoredAntigravityAccount
  parseCredential?: (contents: string) => AntigravityNativeCredential
  syncRefreshedCredential?: (accountId: string, contents: string) => Promise<void>
}): Promise<{ usageHomePath: string; tokenPath: string; absorbedFromDisk: boolean }> {
  const {
    profileDir,
    account,
    parseCredential = parseAntigravityNativeCredential,
    syncRefreshedCredential
  } = input
  const usageHomePath = antigravityIsolatedUsageHomePath(profileDir)
  const geminiDir = join(usageHomePath, '.gemini')
  const cliDir = join(geminiDir, ANTIGRAVITY_USAGE_CLI_DIR)
  const tokenPath = antigravityIsolatedUsageTokenPath(usageHomePath)
  let absorbedFromDisk = false

  await inCredentialFileOrder(`${tokenPath}.mutation`, async () => {
    await ensurePrivateRealDirectory(profileDir)
    await ensurePrivateRealDirectory(usageHomePath)
    await ensurePrivateRealDirectory(geminiDir)
    await ensurePrivateRealDirectory(cliDir)

    let diskContents: string | null = null
    try {
      diskContents = await readAntigravityCredentialFile(tokenPath)
    } catch {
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
  })

  return { usageHomePath, tokenPath, absorbedFromDisk }
}

/** Best-effort post-probe sync of a refreshed token from `usage-home` back to the encrypted vault. */
export async function syncRefreshedAntigravityUsageProbeToken(input: {
  usageHomePath: string
  account: StoredAntigravityAccount
  parseCredential?: (contents: string) => AntigravityNativeCredential
  syncRefreshedCredential: (accountId: string, contents: string) => Promise<void>
}): Promise<boolean> {
  const tokenPath = antigravityIsolatedUsageTokenPath(input.usageHomePath)
  const parseCredential = input.parseCredential ?? parseAntigravityNativeCredential
  return inCredentialFileOrder(`${tokenPath}.mutation`, async () => {
    const diskContents = await readAntigravityCredentialFile(tokenPath).catch(() => null)
    const picked = pickFresherMatchingCredential(input.account, diskContents, parseCredential)
    if (!picked.absorbedFromDisk) {
      return false
    }
    await input.syncRefreshedCredential(input.account.id, picked.credentialContents)
    return true
  })
}

/** Best-effort deletion of a removed account's isolated profile directory (Windows lock retries). */
export async function removeAntigravityIsolatedProfile(
  stateDirectory: string,
  accountId: string
): Promise<void> {
  const profileDir = antigravityIsolatedProfileDir(stateDirectory, accountId)
  await rm(profileDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(
    () => undefined
  )
}

/** Exhaustive FSM resolving the launch route for an Antigravity session. */
export function resolveAntigravityLaunchRoute(input: {
  authMethod: AntigravityChatAuthConfig['method']
  pinnedAccountId?: string | null
  pinnedByBotId?: string | null
  selectedAccountId: string | null
  accounts: readonly StoredAntigravityAccount[]
  hasExistingHostConversation: boolean
  stateDirectory: string
  hostHome: string
}): AntigravityAccountLaunchRoute {
  if (input.authMethod !== 'oauth-personal' && input.authMethod !== 'oauth-business') {
    return { kind: 'non-google-override' }
  }
  if (input.pinnedAccountId) {
    const pinned = input.accounts.find((account) => account.id === input.pinnedAccountId)
    if (!pinned) {
      return {
        kind: 'refused',
        reason: 'pinnedAccountMissing',
        message:
          'The Antigravity account pinned to this bot is no longer saved. Pick another account or follow the host account in Bot settings.'
      }
    }
    const proxy = resolveStoredAntigravityAccountProxy(pinned)
    if (proxy?.kind === 'invalid') {
      return { kind: 'refused', reason: 'invalidAccountProxy', message: proxy.message }
    }
    return {
      kind: 'isolated-saved',
      accountId: pinned.id,
      profileDir: antigravityIsolatedProfileDir(input.stateDirectory, pinned.id),
      pinnedByBotId: input.pinnedByBotId ?? null,
      proxy
    }
  }
  if (!input.selectedAccountId) {
    return { kind: 'host-direct', hostHome: input.hostHome }
  }
  const selected = input.accounts.find((account) => account.id === input.selectedAccountId)
  if (!selected) {
    return { kind: 'host-direct', hostHome: input.hostHome }
  }
  const proxy = resolveStoredAntigravityAccountProxy(selected)
  if (proxy?.kind === 'invalid') {
    return { kind: 'refused', reason: 'invalidAccountProxy', message: proxy.message }
  }
  if (input.hasExistingHostConversation) {
    return {
      kind: 'legacy-host-saved',
      accountId: selected.id,
      hostHome: input.hostHome,
      proxy
    }
  }
  return {
    kind: 'isolated-saved',
    accountId: selected.id,
    profileDir: antigravityIsolatedProfileDir(input.stateDirectory, selected.id),
    pinnedByBotId: null,
    proxy
  }
}
