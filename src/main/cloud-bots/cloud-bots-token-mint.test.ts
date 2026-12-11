import { describe, expect, it, vi } from 'vitest'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import { createBotsTokenCache, postMint, type BotsIdentity } from './cloud-bots-token-mint'

const NOW = 1_795_000_000_000
const TEAM_A: BotsIdentity = { userId: 'user_1', orgId: 'org_a' }
const TEAM_B: BotsIdentity = { userId: 'user_1', orgId: 'org_b' }

function cache(start: BotsIdentity = TEAM_A) {
  let identity: BotsIdentity | null = start
  let clock = NOW
  let minted = 0
  const mint = vi.fn(async (who: BotsIdentity) => ({
    ok: true as const,
    value: { token: `${who.orgId}-${++minted}`, expiresAt: clock + 300_000 }
  }))
  const tokens = createBotsTokenCache({ identity: () => identity, mint, now: () => clock })
  return {
    tokens,
    mint,
    switchTo: (next: BotsIdentity | null) => (identity = next),
    advance: (ms: number) => (clock += ms)
  }
}

describe('bots token cache', () => {
  it('keeps one token per account and team, and never reuses it after a team switch', async () => {
    const { tokens, mint, switchTo } = cache()
    expect(await tokens.get()).toMatchObject({ ok: true, token: 'org_a-1' })
    expect(await tokens.get()).toMatchObject({ ok: true, token: 'org_a-1' })
    switchTo(TEAM_B)
    expect(await tokens.get()).toMatchObject({ ok: true, token: 'org_b-2', identity: TEAM_B })
    expect(mint).toHaveBeenCalledTimes(2)
  })

  it('mints again 30 s before expiry, and after the connector refuses the token', async () => {
    const { tokens, mint, advance } = cache()
    await tokens.get()
    advance(300_000 - 30_000)
    expect(await tokens.get()).toMatchObject({ token: 'org_a-2' })
    tokens.invalidate('org_a-2')
    expect(await tokens.get()).toMatchObject({ token: 'org_a-3' })
    expect(mint).toHaveBeenCalledTimes(3)
  })

  it('answers signed_out with no account or team, without minting', async () => {
    const { tokens, mint, switchTo } = cache()
    switchTo(null)
    expect(await tokens.get()).toEqual({ ok: false, error: { code: 'signed_out', status: 401 } })
    expect(mint).not.toHaveBeenCalled()
  })
})

describe('bots token mint answers', () => {
  const session = { accessToken: 'access-1' } as const satisfies Partial<OrcaCloudSession>
  const mint = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify(body), { status, headers })
    )
    return {
      fetchImpl,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: postMint reads only accessToken from the session.
      run: () => postMint('https://auth.test/mint', session as OrcaCloudSession, TEAM_A, fetchImpl)
    }
  }

  it('sends the team without following redirects, and reads the token', async () => {
    const { fetchImpl, run } = mint(200, {
      botsToken: 'jwt',
      expiresAt: NOW,
      accountId: 'org:org_a'
    })
    expect(await run()).toEqual({ ok: true, value: { token: 'jwt', expiresAt: NOW } })
    const init = fetchImpl.mock.calls[0][1]
    expect(init?.redirect).toBe('manual')
    expect(init?.body).toBe(JSON.stringify({ orgId: 'org_a' }))
  })

  it.each([
    ['bots_not_entitled', 'not_available'],
    ['org_required', 'team_required'],
    ['not_a_member', 'not_member'],
    ['desktop_session_required', 'signed_out'],
    ['mfa_required', 'mfa_required']
  ])('reads a 403 %s as %s', async (error, code) => {
    expect(await mint(403, { error }).run()).toEqual({ ok: false, error: { code, status: 403 } })
  })

  it('keeps the rate limit’s retry time', async () => {
    expect(await mint(429, { error: 'rate_limited' }, { 'retry-after': '12' }).run()).toEqual({
      ok: false,
      error: { code: 'rate_limited', status: 429, retryable: true, retryAfterMs: 12_000 }
    })
  })
})
