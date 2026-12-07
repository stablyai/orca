import { describe, expect, it } from 'vitest'
import { httpSkillsConnection, McpSkillsRequestError } from './mcp-skills-connection'

function ask(body: string, contentType = 'application/json', status = 200) {
  const fetchImpl: typeof fetch = async () =>
    new Response(body, { status, headers: { 'content-type': contentType } })
  const connection = httpSkillsConnection(
    { transport: 'http', name: 's', url: 'http://localhost/mcp', headers: {} },
    fetchImpl
  )
  return connection.request('skills/list', {}, new AbortController().signal)
}

describe('httpSkillsConnection answers', () => {
  it('returns the result of a valid answer', async () => {
    await expect(ask('{"jsonrpc":"2.0","id":1,"result":{"ok":1}}')).resolves.toEqual({ ok: 1 })
  })

  it.each([
    ['an error body that is not JSON-RPC', '{"error":"temporarily unavailable"}', 503],
    ['an answer for another id', '{"jsonrpc":"2.0","id":2,"result":{}}', 200],
    ['an answer without jsonrpc 2.0', '{"id":1,"result":{}}', 200]
  ])('treats %s as a transport failure', async (_label, body, status) => {
    await expect(ask(body, 'application/json', status)).rejects.toBeInstanceOf(
      McpSkillsRequestError
    )
  })

  it('treats an SSE answer for another id as a transport failure', async () => {
    await expect(
      ask('data: {"jsonrpc":"2.0","id":2,"result":{}}\n\n', 'text/event-stream')
    ).rejects.toBeInstanceOf(McpSkillsRequestError)
  })
})
