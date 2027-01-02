import { hasChatGptCredential } from './codex-credential-fields'
import { isPlainRecord } from '#shared/validation/plain-record'
import { readFileSync } from 'node:fs'
import type { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { CodexSystemDefaultIdentity } from '#shared/agent-accounts/managed-account-types'
import {
  readCodexAuthIdentity,
  type CodexAuthIdentity as ResolvedCodexIdentity
} from './codex-auth-identity'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../managed-homes/host-codex-managed-home-ownership'

export type CodexHostLoginConfig = {
  skipsOpenAiAuth: boolean
  /** False when Codex may keep its login elsewhere, such as the system keyring, or it is unknown. */
  keepsLoginInFile: boolean
}

const API_KEY_AUTH_MODES = new Set(['apikey', 'bedrockApiKey', 'bedrockAccessKeys'])

export function resolveStoredAuthMode(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const auth = parsed as Record<string, unknown>
  if (auth.auth_mode != null) {
    return typeof auth.auth_mode === 'string' ? auth.auth_mode : null
  }
  if (auth.personal_access_token != null) {
    return 'personalAccessToken'
  }
  if (auth.bedrock_api_key != null) {
    return 'bedrockApiKey'
  }
  if (auth.bedrock_access_keys != null) {
    return 'bedrockAccessKeys'
  }
  if (auth.OPENAI_API_KEY != null) {
    return 'apikey'
  }
  return 'chatgpt'
}

function hasChatGptTokenIdentity(mode: string | null): boolean {
  return mode === 'chatgpt' || mode === 'chatgptAuthTokens'
}

export function isCodexSubscriptionAuth(auth: unknown): boolean {
  return hasChatGptTokenIdentity(resolveStoredAuthMode(auth))
}

export class CodexAccountIdentity {
  constructor(private readonly paths: Pick<CodexManagedHomePath, 'assert' | 'hasNoLogin'>) {}

  /** True when the home provably holds no auth.json, its ownership marker gone or not. */
  hasNoLogin(managedHomePath: string, accountId: string): Promise<boolean> {
    return this.paths.hasNoLogin(managedHomePath, accountId)
  }

  async readFromHome(
    managedHomePath: string,
    expectedAccountId: string
  ): Promise<ResolvedCodexIdentity> {
    return this.readFromTrustedHome(await this.paths.assert(managedHomePath, expectedAccountId))
  }

  /** `trustedHomePath` has already passed the managed-home ownership check. */
  readFromTrustedHome(
    trustedHomePath: string,
    validate?: (auth: string) => boolean
  ): ResolvedCodexIdentity {
    const authFilePath = join(trustedHomePath, 'auth.json')
    let contents: string
    try {
      contents = readFileSync(authFilePath, 'utf-8')
    } catch (error) {
      // Preserve authenticated homes during rollback when credential reads fail transiently.
      if (isDefinitiveAbsence(error)) {
        throw error
      }
      throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: error })
    }
    if (validate && !validate(contents)) {
      throw new Error('The selected Codex account no longer has a subscription sign-in.')
    }
    return CodexAccountIdentity.fromContents(contents)
  }

  static fromContents(contents: string): ResolvedCodexIdentity {
    let parsed: unknown
    try {
      parsed = JSON.parse(contents)
    } catch {
      // Raw SyntaxError messages may expose credential bytes.
      throw new Error('Codex auth.json is corrupt or not valid JSON')
    }
    if (!hasChatGptTokenIdentity(resolveStoredAuthMode(parsed))) {
      return {
        email: null,
        providerAccountId: null,
        workspaceLabel: null,
        workspaceAccountId: null
      }
    }
    const identity = readCodexAuthIdentity(contents)
    if (!identity) {
      return {
        email: null,
        providerAccountId: null,
        workspaceLabel: null,
        workspaceAccountId: null
      }
    }
    if (
      identity.chatgptUserId &&
      (!isPlainRecord(parsed) || !hasChatGptCredential(parsed.tokens))
    ) {
      return { ...identity, chatgptUserId: null }
    }
    return identity
  }

  /** Resolves the system default live from ~/.codex rather than stored managed-account identity.
   *  'none' is proof that there is no login; one that can't be read stays undefined. */
  resolveSystemDefault({
    skipsOpenAiAuth: usesProviderAuth,
    keepsLoginInFile
  }: CodexHostLoginConfig): CodexSystemDefaultIdentity | undefined {
    let contents: string
    try {
      contents = readFileSync(join(homedir(), '.codex', 'auth.json'), 'utf-8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Environment API keys can authenticate without an auth.json file.
        if (usesProviderAuth || this.hasEnvApiKey()) {
          return this.systemDefaultIdentity(false, 'api-key')
        }
        return keepsLoginInFile ? this.systemDefaultIdentity(false, 'none') : undefined
      }
      console.warn(
        '[codex-accounts] Failed to read system-default Codex identity',
        code ?? 'unknown-error'
      )
      return usesProviderAuth ? this.systemDefaultIdentity(true, 'api-key') : undefined
    }

    if (usesProviderAuth) {
      return this.systemDefaultIdentity(true, 'api-key')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(contents)
    } catch {
      // Keep malformed credentials out of parser error logs.
      console.warn('[codex-accounts] System-default Codex auth is not valid JSON')
      return undefined
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn('[codex-accounts] System-default Codex auth has an unexpected format')
      return undefined
    }
    const mode = resolveStoredAuthMode(parsed)
    if (!mode || API_KEY_AUTH_MODES.has(mode)) {
      return mode ? this.systemDefaultIdentity(true, 'api-key') : undefined
    }

    const identity = hasChatGptTokenIdentity(mode) ? readCodexAuthIdentity(contents) : null
    return {
      hasAuth: true,
      authKind: 'oauth',
      email: identity?.email ?? null,
      providerAccountId: identity?.providerAccountId ?? null,
      workspaceLabel: identity?.workspaceLabel ?? null
    }
  }

  private systemDefaultIdentity(
    hasAuth: boolean,
    authKind: CodexSystemDefaultIdentity['authKind']
  ): CodexSystemDefaultIdentity {
    return {
      hasAuth,
      authKind,
      email: null,
      providerAccountId: null,
      workspaceLabel: null
    }
  }

  private hasEnvApiKey(): boolean {
    const key = process.env.OPENAI_API_KEY
    return typeof key === 'string' && key.trim() !== ''
  }
}
