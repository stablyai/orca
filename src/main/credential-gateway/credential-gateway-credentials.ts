import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageCredentialFile } from '../credentials/credential-file-io'
import type { CredentialGatewayAgent } from './credential-gateway-routes'

/** Where one account's login lives on the coordinator: a Claude config folder or a Codex home. */
export type CredentialGatewayAccountHome = {
  agent: CredentialGatewayAgent
  accountId: string | null
  home: string
}

export type CredentialGatewayCredential = {
  accessToken: string
  /** Epoch ms; null when the login does not say. */
  expiresAt: number | null
  /** Codex: the ChatGPT account the token belongs to. */
  providerAccountId: string | null
}

// The endpoints and client ids the shipped CLIs refresh with (Claude Code 2.1.x, Codex 0.17x).
const CLAUDE_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const REFRESH_TIMEOUT_MS = 45_000
/** Refreshed this close to expiry, so a long request never starts on a token about to lapse. */
export const CREDENTIAL_GATEWAY_REFRESH_WINDOW_MS = 5 * 60_000

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function loginFile(account: CredentialGatewayAccountHome): string {
  return join(account.home, account.agent === 'claude' ? '.credentials.json' : 'auth.json')
}

async function readLogin(account: CredentialGatewayAccountHome): Promise<JsonRecord> {
  const parsed: unknown = JSON.parse(await readFile(loginFile(account), 'utf8'))
  if (!isRecord(parsed)) {
    throw new Error(`The ${account.agent} login file is not an object.`)
  }
  return parsed
}

/** A JWT's `exp` in epoch ms, read without verifying it (the provider does that). */
export function jwtExpiresAt(token: string): number | null {
  const payload = token.split('.')[1]
  if (!payload) {
    return null
  }
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return isRecord(claims) && typeof claims.exp === 'number' ? claims.exp * 1000 : null
  } catch {
    return null
  }
}

function credentialOf(
  account: CredentialGatewayAccountHome,
  login: JsonRecord
): CredentialGatewayCredential {
  if (account.agent === 'claude') {
    const oauth = login.claudeAiOauth
    if (!isRecord(oauth) || typeof oauth.accessToken !== 'string') {
      throw new Error('The Claude account has no subscription login.')
    }
    return {
      accessToken: oauth.accessToken,
      expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
      providerAccountId: null
    }
  }
  const tokens = login.tokens
  if (!isRecord(tokens) || typeof tokens.access_token !== 'string') {
    throw new Error('The Codex account has no ChatGPT login.')
  }
  return {
    accessToken: tokens.access_token,
    expiresAt: jwtExpiresAt(tokens.access_token),
    providerAccountId: typeof tokens.account_id === 'string' ? tokens.account_id : null
  }
}

export async function readCredentialGatewayCredential(
  account: CredentialGatewayAccountHome
): Promise<CredentialGatewayCredential> {
  return credentialOf(account, await readLogin(account))
}

async function postRefresh(url: string, body: JsonRecord): Promise<JsonRecord> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS)
  })
  // The provider's error body may echo credential material: only the status is kept.
  if (!response.ok) {
    throw new Error(`The login could not be refreshed (HTTP ${response.status}).`)
  }
  const parsed: unknown = await response.json()
  if (!isRecord(parsed) || typeof parsed.access_token !== 'string') {
    throw new Error('The refresh answer has no access token.')
  }
  return parsed
}

async function refreshClaude(login: JsonRecord): Promise<JsonRecord> {
  const oauth = isRecord(login.claudeAiOauth) ? login.claudeAiOauth : null
  if (!oauth || typeof oauth.refreshToken !== 'string') {
    throw new Error('The Claude login cannot be refreshed; sign in again.')
  }
  const scopes = Array.isArray(oauth.scopes)
    ? oauth.scopes.filter((s) => typeof s === 'string')
    : []
  const answer = await postRefresh(CLAUDE_TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: oauth.refreshToken,
    client_id: CLAUDE_CLIENT_ID,
    ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {})
  })
  const expiresIn = typeof answer.expires_in === 'number' ? answer.expires_in : null
  return {
    ...login,
    claudeAiOauth: {
      ...oauth,
      accessToken: answer.access_token,
      ...(typeof answer.refresh_token === 'string' ? { refreshToken: answer.refresh_token } : {}),
      ...(expiresIn !== null ? { expiresAt: Date.now() + expiresIn * 1000 } : {})
    }
  }
}

async function refreshCodex(login: JsonRecord): Promise<JsonRecord> {
  const tokens = isRecord(login.tokens) ? login.tokens : null
  if (!tokens || typeof tokens.refresh_token !== 'string' || tokens.refresh_token === '') {
    throw new Error('The Codex login cannot be refreshed; sign in again.')
  }
  const answer = await postRefresh(CODEX_TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: CODEX_CLIENT_ID
  })
  return {
    ...login,
    tokens: {
      ...tokens,
      access_token: answer.access_token,
      ...(typeof answer.id_token === 'string' ? { id_token: answer.id_token } : {}),
      ...(typeof answer.refresh_token === 'string' ? { refresh_token: answer.refresh_token } : {})
    },
    last_refresh: new Date().toISOString()
  }
}

const refreshing = new Map<string, Promise<CredentialGatewayCredential>>()

/**
 * One refresh per account at a time. The login is read again first: one another process refreshed
 * since `staleToken` was used is taken as it is, so a rotated refresh token is never spent twice.
 */
export function refreshCredentialGatewayCredential(
  account: CredentialGatewayAccountHome,
  staleToken: string | null
): Promise<CredentialGatewayCredential> {
  const file = loginFile(account)
  const running = refreshing.get(file)
  if (running) {
    return running
  }
  const run = (async () => {
    const login = await readLogin(account)
    const current = credentialOf(account, login)
    if (staleToken !== null && current.accessToken !== staleToken) {
      return current
    }
    const next = account.agent === 'claude' ? await refreshClaude(login) : await refreshCodex(login)
    await stageCredentialFile(file, JSON.stringify(next, null, 2), { durable: true })
    return credentialOf(account, next)
  })().finally(() => refreshing.delete(file))
  refreshing.set(file, run)
  return run
}

/** The login to send now: refreshed first when it is about to expire. */
export async function freshCredentialGatewayCredential(
  account: CredentialGatewayAccountHome,
  now: number = Date.now()
): Promise<CredentialGatewayCredential> {
  const credential = await readCredentialGatewayCredential(account)
  if (
    credential.expiresAt !== null &&
    credential.expiresAt - now < CREDENTIAL_GATEWAY_REFRESH_WINDOW_MS
  ) {
    return refreshCredentialGatewayCredential(account, credential.accessToken)
  }
  return credential
}
