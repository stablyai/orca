// Signs a person in to GitHub for a bot, by the code they type on GitHub's page. gh is never used for
// it: its own sign-in and sign-out also change the account that is signed in on the computer.
import * as z from 'zod'
import { GITHUB_CODE_PAGE } from '#shared/bots/connectors/bot-github-connect'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

// What `gh auth login` asks for, without gists and with workflow files.
const SCOPES = 'repo read:org workflow'
const TIMEOUT_MS = 15_000

export type GitHubHttp = {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  clientId: string
  now?: () => number
}

export type GitHubDeviceCode = {
  deviceCode: string
  /** What the person types at `GITHUB_CODE_PAGE`. */
  userCode: string
  intervalMs: number
  expiresAt: number
}

export type GitHubTokens = {
  token: string
  /** Absent where GitHub gives one without an end. */
  expiresAt?: number
  refreshToken?: string
}

const DeviceCode = lazyZodSchema(() =>
  z.object({
    device_code: z.string().min(1),
    user_code: z.string().min(1),
    verification_uri: z.literal(GITHUB_CODE_PAGE),
    expires_in: z.number().positive(),
    interval: z.number().positive()
  })
)
const Tokens = lazyZodSchema(() =>
  z.object({
    access_token: z.string().min(1),
    expires_in: z.number().positive().optional(),
    refresh_token: z.string().min(1).optional()
  })
)
const Refusal = lazyZodSchema(() =>
  z.object({ error: z.string(), interval: z.number().positive().optional() })
)
const User = lazyZodSchema(() =>
  z.object({ login: z.string().min(1), id: z.number().int().positive() })
)

async function post(http: GitHubHttp, path: string, fields: object): Promise<unknown> {
  const response = await http.fetch(`https://github.com/login/${path}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: http.clientId, ...fields }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  return await response.json()
}

export async function askGitHubDeviceCode(http: GitHubHttp): Promise<GitHubDeviceCode> {
  const answer = DeviceCode.parse(await post(http, 'device/code', { scope: SCOPES }))
  return {
    deviceCode: answer.device_code,
    userCode: answer.user_code,
    intervalMs: answer.interval * 1000,
    expiresAt: (http.now ?? Date.now)() + answer.expires_in * 1000
  }
}

type GitHubTokenAnswer =
  | { kind: 'tokens'; tokens: GitHubTokens }
  | { kind: 'pending'; intervalMs?: number }
  /** GitHub's own word, e.g. `access_denied`. */
  | { kind: 'refused'; error: string }

/** Whether the person has finished on GitHub's page. */
export function askGitHubTokens(http: GitHubHttp, deviceCode: string): Promise<GitHubTokenAnswer> {
  return tokensFor(http, {
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  })
}

/** GitHub ends the old pair with this, so the new one has to be kept before it is used. */
export function renewGitHubTokens(
  http: GitHubHttp,
  refreshToken: string
): Promise<GitHubTokenAnswer> {
  return tokensFor(http, { refresh_token: refreshToken, grant_type: 'refresh_token' })
}

async function tokensFor(http: GitHubHttp, fields: object): Promise<GitHubTokenAnswer> {
  const answer = await post(http, 'oauth/access_token', fields)
  const refusal = Refusal.safeParse(answer).data
  if (refusal) {
    return refusal.error === 'authorization_pending' || refusal.error === 'slow_down'
      ? {
          kind: 'pending',
          ...(refusal.interval ? { intervalMs: refusal.interval * 1000 } : {})
        }
      : { kind: 'refused', error: refusal.error }
  }
  const given = Tokens.parse(answer)
  return {
    kind: 'tokens',
    tokens: {
      token: given.access_token,
      ...(given.expires_in
        ? { expiresAt: (http.now ?? Date.now)() + given.expires_in * 1000 }
        : {}),
      ...(given.refresh_token ? { refreshToken: given.refresh_token } : {})
    }
  }
}

/** Whose sign-in it is; null when GitHub no longer takes it. */
export async function gitHubUserOf(
  http: Pick<GitHubHttp, 'fetch'>,
  token: string
): Promise<{ login: string; userId: string } | null> {
  const response = await http.fetch('https://api.github.com/user', {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (response.status === 401) {
    return null
  }
  const { login, id } = User.parse(await response.json())
  return { login, userId: String(id) }
}
