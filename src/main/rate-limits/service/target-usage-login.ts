import { createHash } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { claudeStateLogin } from '../../claude-accounts/sign-in/claude-account-folder'
import { readClaudeStateObjectAsync } from '../../claude-accounts/sign-in/claude-state-login'
import { resolveWslClaudeConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import { createAuthFilesystemOperation } from '../providers/auth-filesystem-operation'
import { parseClaudeOAuthCredentialsJson } from '../providers/claude/claude-oauth-credentials'

const LOGIN_READ_TIMEOUT_MS = 5_000

/** An opaque key that survives token renewal; null when signed out, undefined when it could not be read. */
export type TargetUsageLogin = string | null | undefined

export function readWslClaudeUsageLogin(
  preparation: ClaudeRuntimeAuthPreparation | undefined,
  signal: AbortSignal
): Promise<TargetUsageLogin> {
  const configDir = preparation?.usageError ? '' : preparation?.configDir
  return preparation && configDir
    ? readLogin(configDir, signal, async () => {
        const credentials = await readTextOrAbsent(join(configDir, '.credentials.json'))
        if (credentials === null) {
          return null
        }
        const oauth = parseClaudeOAuthCredentialsJson(credentials, 'credentials-file')
        if (oauth.unavailable || (!oauth.token && !oauth.hasRefreshableCredentials)) {
          return oauth.unavailable ? undefined : null
        }
        const state = await readClaudeStateObjectAsync(
          await resolveWslClaudeConfigFileAsync(preparation)
        )
        // Why null too: a half-written file does not parse, and says nothing about the login.
        if (state.kind === 'io-error' || (state.kind === 'parsed' && !state.value)) {
          return undefined
        }
        const login = state.kind === 'parsed' && state.value ? claudeStateLogin(state.value) : null
        return login
          ? loginKey('account', login.email.toLowerCase(), login.organizationUuid)
          : loginKey('credentials', credentials)
      })
    : Promise.resolve(undefined)
}

export function readCodexUsageLogin(
  homePath: string | null,
  signal: AbortSignal
): Promise<TargetUsageLogin> {
  return homePath
    ? readLogin(homePath, signal, async () => {
        const auth = await readTextOrAbsent(join(homePath, 'auth.json'))
        if (auth === null) {
          return null
        }
        const identity = readCodexAuthIdentity(auth)
        if (!identity) {
          return undefined
        }
        const user = identity.chatgptUserId ?? identity.email?.toLowerCase()
        return user
          ? loginKey('account', user, identity.providerAccountId, identity.workspaceAccountId)
          : loginKey('credentials', auth)
      })
    : Promise.resolve(undefined)
}

async function readLogin(
  home: string,
  signal: AbortSignal,
  read: () => Promise<TargetUsageLogin>
): Promise<TargetUsageLogin> {
  try {
    return await createAuthFilesystemOperation(home, async () => {
      const login = await read()
      if (login === null) {
        // Why: a stopped distro also reports its files missing; only a reachable home proves a sign-out.
        await access(dirname(home))
      }
      return login
    }).wait(AbortSignal.any([signal, AbortSignal.timeout(LOGIN_READ_TIMEOUT_MS)]))
  } catch {
    return undefined
  }
}

async function readTextOrAbsent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function loginKey(...parts: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
