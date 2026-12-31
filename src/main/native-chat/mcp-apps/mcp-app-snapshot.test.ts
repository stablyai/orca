import { expect, it } from 'vitest'
import { MCP_APP_MAX_SNAPSHOT_BYTES } from '#shared/native-chat/mcp-apps/native-chat-mcp-app'
import { readMcpAppDocument } from './mcp-app-snapshot'

it('keeps the first MCP app document that fits with its own policy and the tool call', async () => {
  const app = { uri: 'ui://demo/widget', mimeType: 'text/html;profile=mcp-app' }
  const reply = {
    contents: [
      { ...app, text: '   ' },
      { ...app, text: 'é'.repeat(MCP_APP_MAX_SNAPSHOT_BYTES / 2) },
      { ...app, blob: 'PHA+T0s8L3A+', _meta: { ui: { permissions: { camera: {} } } } },
      { ...app, text: 'later' }
    ]
  }

  const doc = await readMcpAppDocument(reply, {
    server: 'demo',
    tool: 'widget',
    resourceUri: app.uri,
    input: {},
    result: null
  })
  expect(doc?.html).toBe('<p>OK</p>')
  expect(doc?.bytes.toString()).toBe('{"permissions":["camera"],"input":{},"result":null}')
})
