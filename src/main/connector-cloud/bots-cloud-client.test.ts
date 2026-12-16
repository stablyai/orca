import { describe, expect, it } from 'vitest'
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
  it('shows Slack’s own reason when Slack refuses', async () => {
    const result = await clientAnswering(502, {
      error: 'slack_refused',
      message: 'invalid_manifest'
    }).setUpSlackApp('agent-1', 'T1')
    expect(result).toStrictEqual({ ok: false, error: 'slack_refused', detail: 'invalid_manifest' })
  })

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

  it('leaves a refusal without a reason, and every other error, as before', async () => {
    const cases: [number, unknown, string][] = [
      [502, { error: 'slack_refused' }, 'slack_refused'],
      [400, { error: 'grant_expired', message: 'ignored' }, 'grant_expired'],
      [503, { error: 'slack_unavailable', message: 'ignored' }, 'slack_unavailable']
    ]
    for (const [status, body, error] of cases) {
      const result = await clientAnswering(status, body).setUpSlackApp('agent-1', 'T1')
      expect(result).toStrictEqual({ ok: false, error })
    }
  })

  it('keeps the cloud reason on unmapped refusals such as other_host', async () => {
    const message = 'This bot runs on another computer; change its Slack setup on that computer.'
    const otherHost = await clientAnswering(403, {
      error: 'other_host',
      message
    }).slackState('agent-1')
    expect(otherHost).toStrictEqual({ ok: false, error: 'other_host', detail: message })

    const unmappedCode = await clientAnswering(403, {
      error: 'host_key_mismatch'
    }).slackState('agent-1')
    expect(unmappedCode).toStrictEqual({ ok: false, error: 'host_key_mismatch' })
  })

  it('answers a set-up app unchanged', async () => {
    const app = { appId: 'A1', authorizeUrl: 'https://slack.com/oauth/v2/authorize?x=1' }
    const result = await clientAnswering(200, app).setUpSlackApp('agent-1', 'T1')
    expect(result).toStrictEqual({ ok: true, value: app })
  })
})
