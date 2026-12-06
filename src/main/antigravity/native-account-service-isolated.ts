import { randomUUID } from 'node:crypto'
import type { AntigravityAccountSetProxyResult } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl,
  redactAntigravityProxyUrl
} from '../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import {
  resolveStoredAntigravityAccountProxy,
  type ResolvedAntigravityAccountProxy
} from './antigravity-account-proxy-env'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityCredentialIdentity,
  type AntigravityNativeCredential
} from './native-credential-codec'

export async function setAntigravityVaultAccountProxy(
  store: AntigravityAccountStore,
  now: () => number,
  id: string,
  proxyUrl: string | null,
  proxyBypassRules?: string | null
): Promise<AntigravityAccountSetProxyResult> {
  const normalizedUrl = normalizeAntigravityProxyUrl(proxyUrl)
  if (!normalizedUrl.ok) {
    throw new Error(normalizedUrl.message)
  }
  const normalizedBypass = normalizeAntigravityProxyBypassRules(proxyBypassRules)
  if (!normalizedBypass.ok) {
    throw new Error(normalizedBypass.message)
  }
  const vault = await store.read()
  const account = vault.accounts.find((entry) => entry.id === id)
  if (!account) {
    throw new Error('Antigravity account was not found.')
  }
  if (!normalizedUrl.value) {
    delete account.proxyUrl
    delete account.proxyBypassRules
    delete account.proxyInvalid
  } else {
    account.proxyUrl = normalizedUrl.value
    delete account.proxyInvalid
    if (normalizedBypass.value) {
      account.proxyBypassRules = normalizedBypass.value
    } else {
      delete account.proxyBypassRules
    }
  }
  account.updatedAt = now()
  await store.write(vault)
  return {
    accountId: account.id,
    proxyDisplay: normalizedUrl.value ? redactAntigravityProxyUrl(normalizedUrl.value) : null,
    ...(normalizedUrl.value && normalizedUrl.hasCredentials
      ? { proxyHasCredentials: true as const }
      : {}),
    proxyBypassRules: normalizedUrl.value && normalizedBypass.value ? normalizedBypass.value : null
  }
}

export async function readAntigravityAccountLaunchCredential(
  store: AntigravityAccountStore,
  accountId: string
): Promise<{
  account: StoredAntigravityAccount
  proxy: ResolvedAntigravityAccountProxy | null
} | null> {
  const vault = await store.read()
  const account = vault.accounts.find((entry) => entry.id === accountId)
  return account ? { account, proxy: resolveStoredAntigravityAccountProxy(account) } : null
}

export async function readSelectedAntigravityAccountProxy(store: AntigravityAccountStore): Promise<{
  accountId: string
  proxy: ResolvedAntigravityAccountProxy | null
} | null> {
  const vault = await store.read()
  if (!vault.selectedAccountId) {
    return null
  }
  const account = vault.accounts.find((entry) => entry.id === vault.selectedAccountId)
  return account
    ? { accountId: account.id, proxy: resolveStoredAntigravityAccountProxy(account) }
    : null
}

export async function syncRefreshedAntigravityAccountCredential(
  store: AntigravityAccountStore,
  parse: (contents: string) => AntigravityNativeCredential,
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean,
  now: () => number,
  accountId: string,
  contents: string
): Promise<boolean> {
  const parsed = parse(contents)
  const vault = await store.read()
  const account = vault.accounts.find((entry) => entry.id === accountId)
  if (!account || !matches(account, parsed)) {
    return false
  }
  const existing = parse(account.credentials)
  const incomingExpiry = parsed.accessTokenExpiresAt ?? 0
  const existingExpiry = existing.accessTokenExpiresAt ?? 0
  if (account.credentials === parsed.contents || incomingExpiry <= existingExpiry) {
    return false
  }
  account.credentials = parsed.contents
  account.email = parsed.identity?.email ?? account.email
  account.subject ??= parsed.identity?.subject ?? null
  account.updatedAt = now()
  await store.write(vault)
  return true
}

export async function upsertIsolatedAntigravityAccountCredential(
  store: AntigravityAccountStore,
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean,
  now: () => number,
  input: {
    credential: AntigravityNativeCredential
    reauthAccountId?: string
    proxyUrl?: string | null
    proxyBypassRules?: string | null
  }
): Promise<{ account: StoredAntigravityAccount; selectedFirst: boolean }> {
  const vault = await store.read()
  const timestamp = now()
  const { credential, reauthAccountId, proxyUrl, proxyBypassRules } = input

  let nextProxy:
    | { mode: 'unchanged' }
    | { mode: 'clear' }
    | { mode: 'set'; proxyUrl: string; proxyBypassRules?: string } = { mode: 'unchanged' }
  if (proxyUrl !== undefined) {
    const normalizedUrl = normalizeAntigravityProxyUrl(proxyUrl)
    if (!normalizedUrl.ok) {
      throw new Error(normalizedUrl.message)
    }
    const normalizedBypass = normalizeAntigravityProxyBypassRules(proxyBypassRules)
    if (!normalizedBypass.ok) {
      throw new Error(normalizedBypass.message)
    }
    nextProxy = normalizedUrl.value
      ? {
          mode: 'set',
          proxyUrl: normalizedUrl.value,
          ...(normalizedBypass.value ? { proxyBypassRules: normalizedBypass.value } : {})
        }
      : { mode: 'clear' }
  }

  const applyProxy = (target: StoredAntigravityAccount): void => {
    if (nextProxy.mode === 'clear') {
      delete target.proxyUrl
      delete target.proxyBypassRules
      delete target.proxyInvalid
    } else if (nextProxy.mode === 'set') {
      target.proxyUrl = nextProxy.proxyUrl
      delete target.proxyInvalid
      if (nextProxy.proxyBypassRules) {
        target.proxyBypassRules = nextProxy.proxyBypassRules
      } else {
        delete target.proxyBypassRules
      }
    }
  }

  let target: StoredAntigravityAccount | undefined
  if (reauthAccountId) {
    target = vault.accounts.find((entry) => entry.id === reauthAccountId)
    if (!target) {
      throw new Error('Antigravity account was not found.')
    }
    if (
      target.subject !== null &&
      credential.identity?.subject &&
      credential.identity.subject !== target.subject
    ) {
      throw new Error(
        'You signed in to a different Google account than the one being re-authenticated. No credentials were changed.'
      )
    }
    target.credentials = credential.contents
    target.authMethod = credential.authMethod
    target.email = credential.identity?.email ?? target.email
    target.subject ??= credential.identity?.subject ?? null
    target.updatedAt = timestamp
    applyProxy(target)
  } else {
    target = vault.accounts.find((entry) => matches(entry, credential))
    if (target) {
      target.credentials = credential.contents
      target.authMethod = credential.authMethod
      target.email = credential.identity?.email ?? target.email
      target.subject ??= credential.identity?.subject ?? null
      target.updatedAt = timestamp
      applyProxy(target)
    } else {
      target = {
        id: randomUUID(),
        email: credential.identity?.email ?? null,
        subject: credential.identity?.subject ?? null,
        authMethod: credential.authMethod,
        credentials: credential.contents,
        createdAt: timestamp,
        updatedAt: timestamp
      }
      applyProxy(target)
      vault.accounts.push(target)
    }
  }

  let selectedFirst = false
  if (!reauthAccountId && vault.selectedAccountId === null) {
    vault.selectedAccountId = target.id
    selectedFirst = true
  }
  await store.write(vault)
  return { account: { ...target }, selectedFirst }
}

export { parseAntigravityNativeCredential }

export async function addCurrentAntigravityVaultAccount(
  deps: {
    store: AntigravityAccountStore
    backend: { read: () => Promise<{ contents: string } | null> }
    logins: {
      savedAs: (
        vault: AntigravityAccountVault,
        accountId: string | undefined,
        replacing?: string
      ) => Promise<boolean>
    }
    rewrittenLogins: {
      identifyToSave: (
        current: AntigravityNativeCredential,
        options?: { replacing?: string }
      ) => Promise<AntigravityCredentialIdentity | null>
    }
    reconcile: () => Promise<{
      vault: AntigravityAccountVault
      current: AntigravityNativeCredential | null
    }>
    matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
    updateSnapshot: (
      vault: AntigravityAccountVault,
      current: AntigravityNativeCredential
    ) => boolean
    now: () => number
  },
  options?: { replacing?: string }
) {
  const { vault, current } = await deps.reconcile()
  if (!current) {
    throw new Error('Sign in with agy on this execution host, then save the current account.')
  }
  const existing = vault.accounts.find((entry) => deps.matches(entry, current))
  if (existing) {
    if (await deps.logins.savedAs(vault, existing.id, options?.replacing)) {
      await deps.store.write(vault)
    }
    return { vault, current }
  }
  const identity = await deps.rewrittenLogins.identifyToSave(current, options)
  if (!current.identity && (await deps.backend.read())?.contents !== current.contents) {
    throw new Error('The native Antigravity account changed. Save the current account again.')
  }
  const identified = { ...current, identity }
  const latest = await deps.store.read()
  if (!latest.accounts.some((entry) => deps.matches(entry, identified))) {
    const timestamp = deps.now()
    latest.accounts.push({
      id: randomUUID(),
      email: identity?.email ?? null,
      subject: identity?.subject ?? null,
      authMethod: current.authMethod,
      credentials: current.contents,
      createdAt: timestamp,
      updatedAt: timestamp
    })
  }
  deps.updateSnapshot(latest, identified)
  const kept = latest.accounts.find((entry) => deps.matches(entry, identified))
  await deps.logins.savedAs(latest, kept?.id, options?.replacing)
  await deps.store.write(latest)
  return { vault: latest, current: identified }
}
