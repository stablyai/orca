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

  it('answers a set-up app unchanged', async () => {
    const app = { appId: 'A1', authorizeUrl: 'https://slack.com/oauth/v2/authorize?x=1' }
    const result = await clientAnswering(200, app).setUpSlackApp('agent-1', 'T1')
    expect(result).toStrictEqual({ ok: true, value: app })
  })
})
