import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { botsCloudClient } from './bots-cloud-client'
import { requestConnector } from './connector-cloud-request'

// The cloud's real answers to an app set-up.
function clientAnswering(status: number, body: unknown) {
  const fetchImpl: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  const cloud: Parameters<typeof botsCloudClient>[0] = {
    call: (path, requestBody, schema, options) =>
      requestConnector(
        { fetchImpl, url: `https://cloud.test${path}`, body: requestBody, ...options },
        schema
      )
  }
  return botsCloudClient(cloud)
}

describe('setting up an agent’s Slack app', () => {
  it('keeps Slack’s reason on hand-off and post-as, and redacts any Slack token', async () => {
    const reason =
      'invalid_manifest: The display_name cannot be converted to a username: `slackbot`'
    const handOff = await clientAnswering(502, {
      error: 'slack_refused',
      message: reason
    }).redeemSlackHandOff('code-1')
    expect(handOff).toStrictEqual({ ok: false, error: 'slack_refused', detail: reason })

    const postAs = await clientAnswering(502, {
      error: 'slack_refused',
      message:
        'bad token xoxe.xoxp-1-AbC123-def and xapp-1-A0-xyz and xwfp-1-Ab_c-9 and xoxb-1-abc_def_ghi'
    }).setSlackPostAs('agent-1', { v: 1, teamId: 'T1', postAs: 'computer' })
    expect(postAs).toStrictEqual({
      ok: false,
      error: 'slack_refused',
      detail: 'bad token [token] and [token] and [token] and [token]'
    })
  })
})

// Who can ask hides who is already added, so a full answer of added people read as "No one to add".
it('says someone may be missing when Slack’s answer is full', async () => {
  const people = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ id: `U${at}`, name: `Person ${at}` }))
  const completeWith = (count: number) =>
    clientAnswering(200, { members: people(count), complete: true }).slackMembers('agent-1', '')
  expect(await completeWith(50)).toMatchObject({ ok: true, value: { complete: false } })
  expect(await completeWith(49)).toMatchObject({ ok: true, value: { complete: true } })
})

// Wire break: an HTTP-date Retry-After read as no wait retries before the cloud allows.
it('honours an HTTP-date Retry-After, clamped to the cap', async () => {
  const answering = (retryAfter: string) =>
    requestConnector(
      {
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: 'busy' }), {
            status: 503,
            headers: { 'content-type': 'application/json', 'retry-after': retryAfter }
          }),
        url: 'https://cloud.test/x'
      },
      z.object({})
    )
  const soon = new Date(Date.now() + 90_000).toUTCString()
  await expect(answering(soon)).resolves.toMatchObject({ ok: false, status: 503 })
  const dated = await answering(soon)
  expect(dated.ok).toBe(false)
  if (!dated.ok) {
    expect(dated.retryAfterMs).toBeGreaterThan(80_000)
    expect(dated.retryAfterMs).toBeLessThanOrEqual(90_000)
  }
  const far = await answering(new Date(Date.now() + 3_600_000).toUTCString())
  expect(far.ok).toBe(false)
  if (!far.ok) {
    expect(far.retryAfterMs).toBe(600_000)
  }
  // Date.parse would normalize this to 3 Mar 2027; an impossible date is no wait.
  const impossible = await answering('Wed, 31 Feb 2027 12:00:00 GMT')
  expect(impossible.ok).toBe(false)
  if (!impossible.ok) {
    expect(impossible.retryAfterMs).toBeNull()
  }
})
