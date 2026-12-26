import { describe, expect, it } from 'vitest'
import { parseGlabApiResponse, parseGlabJsonList } from './glab-api-response'

describe('parseGlabApiResponse', () => {
  it('uses the final HTTP response block after proxy CONNECT or redirect headers', () => {
    const proxied = [
      'HTTP/1.1 200 Connection established',
      'Proxy-Agent: corp-proxy',
      '',
      'HTTP/1.1 301 Moved Permanently',
      'Location: https://gitlab.example.com/api/v4/projects/1/issues',
      '',
      'HTTP/2 200',
      'X-Next-Page: 2',
      'RateLimit-Remaining: 42',
      '',
      '[{"id":1}]'
    ].join('\r\n')

    const parsed = parseGlabApiResponse(proxied)
    expect(parsed.status).toBe(200)
    expect(parsed.headers).toEqual({
      'x-next-page': '2',
      'ratelimit-remaining': '42'
    })
    expect(parseGlabJsonList<{ id: number }>(parsed.body)).toEqual([{ id: 1 }])
  })

  it('captures the final status after a redirect to an error response', () => {
    const redirected = [
      'HTTP/1.1 302 Found',
      'Location: https://gitlab.example.com/api/graphql',
      '',
      'HTTP/1.1 404 Not Found',
      'Content-Type: application/json',
      '',
      '{"message":"404 Not Found"}'
    ].join('\n')

    expect(parseGlabApiResponse(redirected)).toEqual({
      status: 404,
      headers: { 'content-type': 'application/json' },
      body: '{"message":"404 Not Found"}'
    })
  })

  it('leaves raw non-HTTP output with blank lines intact', () => {
    const raw = '{\n\n  "error": "plain body"\n}'
    expect(parseGlabApiResponse(raw)).toEqual({
      body: raw,
      headers: {}
    })
  })
})
