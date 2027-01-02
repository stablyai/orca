import { expect, it } from 'vitest'
import {
  callMcpToolDirect,
  listMcpToolsDirect,
  readMcpResourceDirect,
  type DirectMcpServer
} from './mcp-app-direct-client'

// A stdio MCP server answering initialize, tools/list, tools/call and resources/read.
const SERVER = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let initialized = false
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  const lines = buf.split('\\n')
  buf = lines.pop()
  for (const line of lines) {
    if (!line.trim()) continue
    const m = JSON.parse(line)
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {} } })
    else if (m.method === 'notifications/initialized') initialized = true
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, ...(initialized ? { result: { tools: [{ name: 'widget', _meta: { ui: { resourceUri: 'ui://demo/widget' } } }] } } : { error: { code: -32600, message: 'not initialized' } }) })
    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'called ' + m.params.name }], structuredContent: { ok: true } } })
    else if (m.method === 'resources/read') send({ jsonrpc: '2.0', id: m.id, result: { contents: [{ uri: m.params.uri, mimeType: 'text/html;profile=mcp-app', text: '<p>hi</p>' }] } })
    else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no method' } })
  }
})
`

const server: DirectMcpServer = {
  name: 'demo',
  transport: 'stdio',
  command: process.execPath,
  args: ['-e', SERVER],
  env: {},
  cwd: process.cwd()
}

it('reads an app document and calls a tool over a direct stdio MCP connection', async () => {
  expect(await listMcpToolsDirect(server)).toEqual([
    { name: 'widget', _meta: { ui: { resourceUri: 'ui://demo/widget' } } }
  ])

  expect(await readMcpResourceDirect(server, 'ui://demo/widget')).toEqual({
    contents: [
      { uri: 'ui://demo/widget', mimeType: 'text/html;profile=mcp-app', text: '<p>hi</p>' }
    ]
  })

  expect(await callMcpToolDirect(server, 'widget', { a: 1 })).toEqual({
    content: [{ type: 'text', text: 'called widget' }],
    structuredContent: { ok: true }
  })
})
