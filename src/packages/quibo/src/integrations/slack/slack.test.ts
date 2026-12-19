import { describe, expect, it, vi } from 'vitest'
import { statusCard } from './cards'
import { createSlackClient } from './client'
import { parseSlackPayload } from './events'
import { verifySlackSignature } from './signature'

describe('slack', () => {
  // The worked example in Slack's request-verification guide.
  const request = {
    signingSecret: '8f742231b10e8888abcd99yyyzzz85a5',
    timestamp: '1531420618',
    signature: 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503',
    body: 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c',
    nowSeconds: 1531420618
  }

  it('accepts only a signed, fresh request', () => {
    expect(verifySlackSignature(request)).toBe(true)
    expect(verifySlackSignature({ ...request, body: `${request.body}x` })).toBe(false)
    expect(verifySlackSignature({ ...request, nowSeconds: 1531420618 + 301 })).toBe(false)
  })

  it('never turns ticket text into a mention', () => {
    const card = statusCard([{ id: 'ET-1', title: '<!channel> & co', phase: 'build' }])
    expect(card.text).toBe('*ET-1* &lt;!channel&gt; &amp; co (build)')
  })

  it('ignores bot posts so a relay cannot loop', () => {
    const event = { type: 'message', user: 'U1', channel: 'C1', thread_ts: '1.0', ts: '2.0' }
    const payload = { type: 'event_callback', event_id: 'E1', event: { ...event, text: 'hi' } }
    expect(parseSlackPayload(payload).type).toBe('thread-reply')
    expect(parseSlackPayload({ ...payload, event: { ...payload.event, bot_id: 'B1' } })).toEqual({
      type: 'ignored'
    })
  })

  it('makes no request while off', async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    const client = createSlackClient({ botToken: 'xoxb-test', fetch: fetchSpy })
    await expect(client.postMessage('C1', statusCard([]))).rejects.toThrow('Slack is off')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
