import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-client'
import { postBotInvite } from './bot-invite-email'

const invite = { to: 'alice@example.com', agentName: 'Ada' }

function answering(status: number, body?: unknown): typeof fetch {
  return async () =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
}

describe('invite email', () => {
  afterEach(() => setMainHttpClient(null))

  it('is sent only when the cloud says it went out', async () => {
    const config = 'https://auth.example'
    await expect(postBotInvite(config, 't', invite, answering(200, { sent: true }))).resolves.toBe(
      true
    )
    // Log mode and refusals.
    await expect(
      postBotInvite(config, 't', invite, answering(200, { sent: false, reason: 'logged' }))
    ).resolves.toBe(false)
    // Its hourly limit: the share stands and the row says Email not sent yet.
    await expect(
      postBotInvite(config, 't', invite, answering(429, { error: 'rate_limited' }))
    ).resolves.toBe(false)
    // An older cloud with no invite route.
    await expect(postBotInvite(config, 't', invite, answering(404))).resolves.toBe(false)
  })

  it('throws on a rejected token, so the session refreshes', async () => {
    await expect(
      postBotInvite('https://auth.example', 't', invite, answering(401))
    ).rejects.toBeInstanceOf(OrcaCloudRequestError)
  })

  it('posts the email, agent name and a fresh request id with the token', async () => {
    const sent: Request[] = []
    const capture: typeof fetch = async (url, init) => {
      sent.push(new Request(url, init))
      return new Response(JSON.stringify({ sent: true }), { status: 200 })
    }
    await postBotInvite('https://auth.example', 'token-1', invite, capture)
    expect(sent[0]?.url).toBe('https://auth.example/v1/desktop/agent-invites')
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer token-1')
    const body = await sent[0]?.json()
    expect(body).toMatchObject(invite)
    expect(body.mascot).toBeUndefined()
    expect(body.requestId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
  })

  it('includes only the built-in mascot id when provided', async () => {
    const sent: Request[] = []
    const capture: typeof fetch = async (url, init) => {
      sent.push(new Request(url, init))
      return new Response(JSON.stringify({ sent: true }), { status: 200 })
    }
    await postBotInvite('https://auth.example', 'token-1', { ...invite, mascot: 'A1' }, capture)
    const body = await sent[0]?.json()
    expect(Object.keys(body).sort()).toEqual(['agentName', 'mascot', 'requestId', 'to'])
    expect(body).toMatchObject({ ...invite, mascot: 'A1' })
  })

  it("goes through the app's session fetch by default", async () => {
    const sessionFetch = vi.fn(async () => new Response(JSON.stringify({ sent: true })))
    setMainHttpClient({ fetch: sessionFetch, proxySession: () => null })
    await expect(postBotInvite('https://auth.example', 't', invite)).resolves.toBe(true)
    expect(sessionFetch).toHaveBeenCalledWith(
      'https://auth.example/v1/desktop/agent-invites',
      expect.objectContaining({ method: 'POST', credentials: 'omit' })
    )
  })
})
