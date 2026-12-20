import { expect, it } from 'vitest'
import { captureCodexResourceLinks, readCodexResourceLink } from './codex-mcp-resource-links'

it('allows a plain hosted resource only through the thread and account that issued it', async () => {
  const uri = 'b24-disk://attachment/synthetic'
  const result = { content: [{ type: 'resource_link', uri, name: 'synthetic.docx' }] }
  const call = {
    id: 'tool-call',
    type: 'mcpToolCall',
    status: 'completed',
    server: 'codex_apps',
    result
  }
  const connection = {
    closed: false,
    request: async (method: string, params?: Record<string, unknown>) => {
      if (
        method !== 'mcpServer/resource/read' ||
        params?.threadId !== 'test-thread' ||
        params.server !== 'codex_apps' ||
        params.uri !== uri ||
        JSON.stringify(params.target) !== '{"connectorId":"dev-connector","linkId":"test-account"}'
      ) {
        throw new Error('The request does not address the issuing account.')
      }
      return {
        contents: [
          { uri: 'b24-disk://different', text: 'wrong file' },
          { uri, blob: 'UEsDBA==' }
        ]
      }
    }
  }
  const appContext = { connectorId: 'dev-connector', linkId: 'test-account', resourceUri: null }
  expect(
    captureCodexResourceLinks(connection, 'test-thread', {
      ...call,
      result: { ...result, _meta: appContext }
    })
  ).toEqual([])
  expect(
    captureCodexResourceLinks(connection, 'test-thread', {
      ...call,
      appContext,
      arguments: { link_id: 'other-account' }
    })
  ).toEqual([])
  const [link] = captureCodexResourceLinks(connection, 'test-thread', { ...call, appContext })
  expect(link?.name).toBe('synthetic.docx')
  if (!link) {
    throw new Error('The completed call did not expose a link.')
  }
  await expect(readCodexResourceLink(connection, 'other-thread', link.id)).rejects.toThrow(
    'no longer available'
  )
  await expect(readCodexResourceLink({ ...connection }, 'test-thread', link.id)).rejects.toThrow(
    'no longer available'
  )
  await expect(readCodexResourceLink(connection, 'test-thread', link.id)).resolves.toEqual({
    content: 'UEsDBA==',
    encoding: 'base64'
  })
})
