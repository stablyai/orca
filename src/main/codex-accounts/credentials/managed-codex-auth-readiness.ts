import { savedCodexUser } from './saved-codex-user'
import { hasChatGptCredential, isNonEmptyString } from './codex-credential-fields'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { type CodexAuthIdentity, readCodexAuthIdentity } from './codex-auth-identity'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { isCodexSubscriptionAuth } from './codex-account-identity'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { sleep } from '#shared/timers/sleep'

const AUTH_READY_TIMEOUT_MS = 1_500
const AUTH_READY_RETRY_MS = 25

type StoredCodexAuth = {
  auth_mode?: unknown
  OPENAI_API_KEY?: unknown
  agent_identity?: unknown
  personal_access_token?: unknown
  bedrock_api_key?: unknown
  bedrock_access_keys?: unknown
  last_refresh?: unknown
  tokens?: unknown
}

const KNOWN_CREDENTIAL_KEYS = [
  'OPENAI_API_KEY',
  'tokens',
  'agent_identity',
  'personal_access_token',
  'bedrock_api_key',
  'bedrock_access_keys'
] as const
const KNOWN_AGENT_IDENTITY_RECORD_KEYS = [
  'agent_runtime_id',
  'agent_private_key',
  'plan_type',
  'task_id'
] as const

export function waitForManagedCodexAuthReady(args: {
  codexHomePath: string | null
  settings: GlobalSettings | undefined
  target: CodexAccountSelectionTarget
}): Promise<boolean> | undefined {
  if (isCodexHomeAuthReadyForLaunch(args)) {
    return
  }
  return waitForStoredCodexCredential(join(args.codexHomePath!, 'auth.json'))
}

export function isCodexHomeAuthReadyForLaunch(args: {
  codexHomePath: string | null
  settings: GlobalSettings | undefined
  target: CodexAccountSelectionTarget
}): boolean {
  return (
    args.target.runtime !== 'host' ||
    !args.codexHomePath ||
    !isManagedHostCodexHome(args.codexHomePath, args.settings) ||
    hasStoredCodexCredential(join(args.codexHomePath, 'auth.json'))
  )
}

async function waitForStoredCodexCredential(authPath: string): Promise<boolean> {
  const deadline = Date.now() + AUTH_READY_TIMEOUT_MS
  do {
    await sleep(AUTH_READY_RETRY_MS)
    if (hasStoredCodexCredential(authPath)) {
      return true
    }
  } while (Date.now() < deadline)

  console.warn(
    `[codex-auth-readiness] Managed credential remained unavailable after ${AUTH_READY_TIMEOUT_MS}ms`
  )
  return false
}

function isManagedHostCodexHome(
  codexHomePath: string,
  settings: GlobalSettings | undefined
): boolean {
  const expected = normalizeRuntimePathForComparison(codexHomePath)
  return (
    settings?.codexManagedAccounts?.some(
      (account) =>
        account.managedHomeRuntime !== 'wsl' &&
        normalizeRuntimePathForComparison(account.managedHomePath) === expected
    ) === true
  )
}

export type StoredCodexCredentialState =
  | 'present'
  | 'incomplete'
  | 'missing'
  | 'unreadable'
  | 'no-credential'

// Preserve missing/unreadable states so transient rotation cannot be mistaken for settled logout.
export function readStoredCodexCredentialState(authPath: string): StoredCodexCredentialState {
  let raw: string
  try {
    raw = readFileSync(authPath, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // Windows rotation can temporarily fail reads with EPERM/EBUSY.
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable'
  }
  return storedCredentialState(raw)
}

function storedCredentialState(raw: string): StoredCodexCredentialState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Malformed JSON may be a partial write and cannot prove the credential is gone.
    return 'unreadable'
  }
  if (!isPlainRecord(parsed) || Object.keys(parsed).length === 0) {
    return 'no-credential'
  }
  const auth = parsed as StoredCodexAuth
  const hasCredential =
    auth.auth_mode == null
      ? hasCredentialWithoutDeclaredMode(auth)
      : hasCredentialForDeclaredMode(auth)
  if (hasCredential) {
    return 'present'
  }
  return hasIncompleteCredentialMaterial(auth) ? 'incomplete' : 'no-credential'
}

export function hasStoredCodexCredential(authPath: string): boolean {
  return readStoredCodexCredentialState(authPath) === 'present'
}

export function hasStoredCodexSubscription(contents: string): boolean {
  try {
    const auth: unknown = JSON.parse(contents)
    return isPlainRecord(auth) && isCodexSubscriptionAuth(auth) && hasChatGptCredential(auth.tokens)
  } catch {
    return false
  }
}

function hasCredentialForDeclaredMode(auth: StoredCodexAuth): boolean {
  if (!isNonEmptyString(auth.auth_mode)) {
    return false
  }
  switch (auth.auth_mode) {
    case 'apikey':
      return isNonEmptyString(auth.OPENAI_API_KEY)
    case 'chatgpt':
    case 'chatgptAuthTokens':
      return hasChatGptCredential(auth.tokens)
    case 'agentIdentity':
      return hasAgentIdentityCredential(auth.agent_identity)
    case 'personalAccessToken':
      return isNonEmptyString(auth.personal_access_token)
    case 'bedrockApiKey':
      return hasBedrockApiKey(auth.bedrock_api_key)
    case 'bedrockAccessKeys':
      return hasBedrockAccessKeys(auth.bedrock_access_keys)
    default:
      return true
  }
}

function hasCredentialWithoutDeclaredMode(auth: StoredCodexAuth): boolean {
  const knownCredentialPresent = KNOWN_CREDENTIAL_KEYS.some((key) => key in auth)
  if (knownCredentialPresent) {
    return (
      isNonEmptyString(auth.OPENAI_API_KEY) ||
      hasChatGptCredential(auth.tokens) ||
      hasAgentIdentityCredential(auth.agent_identity) ||
      isNonEmptyString(auth.personal_access_token) ||
      hasBedrockApiKey(auth.bedrock_api_key) ||
      hasBedrockAccessKeys(auth.bedrock_access_keys)
    )
  }
  return Object.keys(auth).some((key) => key !== 'auth_mode' && key !== 'last_refresh')
}

function hasIncompleteCredentialMaterial(auth: StoredCodexAuth): boolean {
  return (
    hasChatGptTokenMaterial(auth.tokens) ||
    hasAgentIdentityMaterial(auth.agent_identity) ||
    hasBedrockAccessKeysMaterial(auth.bedrock_access_keys)
  )
}

function hasAgentIdentityCredential(value: unknown): boolean {
  if (isNonEmptyString(value)) {
    return true
  }
  if (!isPlainRecord(value) || Object.keys(value).length === 0) {
    return false
  }
  return KNOWN_AGENT_IDENTITY_RECORD_KEYS.some((key) => key in value)
    ? isNonEmptyString(value.agent_runtime_id) && isNonEmptyString(value.agent_private_key)
    : true
}

function hasBedrockApiKey(value: unknown): boolean {
  return isPlainRecord(value) && isNonEmptyString(value.api_key)
}

function hasBedrockAccessKeys(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    isNonEmptyString(value.access_key_id) &&
    isNonEmptyString(value.secret_access_key)
  )
}

function hasBedrockAccessKeysMaterial(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    [value.access_key_id, value.secret_access_key, value.session_token].some(isNonEmptyString)
  )
}

function hasChatGptTokenMaterial(tokens: unknown): boolean {
  return (
    isPlainRecord(tokens) &&
    [tokens.access_token, tokens.id_token, tokens.refresh_token].some(isNonEmptyString)
  )
}

function hasAgentIdentityMaterial(value: unknown): boolean {
  return (
    isNonEmptyString(value) || (isPlainRecord(value) && Object.values(value).some(isNonEmptyString))
  )
}

export async function waitForNamedCodexAuth(
  read: () => Promise<string | null>,
  current: () => boolean
): Promise<boolean> {
  const deadline = Date.now() + AUTH_READY_TIMEOUT_MS
  while (current()) {
    const contents = await read()
    if (contents && storedCredentialState(contents) === 'present') {
      return current()
    }
    if (!current() || Date.now() >= deadline) {
      return false
    }
    await sleep(AUTH_READY_RETRY_MS)
  }
  return false
}

export function readMatchedNamedCodexLogin(contents: string, account: CodexManagedAccount) {
  if (!hasStoredCodexSubscription(contents)) {
    return null
  }
  const identity = readCodexAuthIdentity(contents)
  return identity && matchesNamedCodexIdentity(identity, account) ? identity : null
}

export function matchesNamedCodexIdentity(
  identity: CodexAuthIdentity,
  account: CodexManagedAccount
): boolean {
  const provider = account.providerAccountId?.trim()
  const workspace = account.workspaceAccountId?.trim()
  if (
    (!provider && !workspace && (identity.providerAccountId || identity.workspaceAccountId)) ||
    (provider && provider !== identity.providerAccountId) ||
    (workspace && workspace !== identity.workspaceAccountId)
  ) {
    return false
  }
  const user = savedCodexUser(account)
  return user
    ? identity.chatgptUserId === user.id
    : Boolean(identity.email && identity.email === account.email.trim())
}
