import assert from 'node:assert/strict'
import { it } from 'vitest'
import { createCodexMcpApps } from './codex-mcp-apps'

const identity = { connector_id: 'connector-a', link_id: 'link-a' }
const source = async () => ({ name: 'garden.open', _meta: identity })
const call = {
  server: 'catalog',
  tool: 'water',
  arguments: { bed: 'north' },
  retriesDisplayedName: true
}
const noLink = async () => ({ _meta: { connector_id: 'connector-a' } })
const confirmed = { ...call, confirmed: true }
const approvedAlias = { ...confirmed, tool: 'garden.water' }
const tool = {
  name: 'garden.water',
  _meta: { ...identity, ui: { visibility: ['app'] } },
  annotations: { readOnlyHint: true }
}
const write = { ...tool, annotations: { readOnlyHint: false } }
const hidden = { ...tool, _meta: { ...identity, ui: { visibility: ['model'] } } }

function app(threadId: string, initial: Record<string, unknown>) {
  let tools = initial
  const connection = {
    closed: false,
    async request(method: string, params?: Record<string, unknown>) {
      assert.equal(params?.threadId, threadId)
      if (method === 'mcpServerStatus/list') {
        assert.equal(params?.serverName, 'catalog')
        return { data: [{ name: 'catalog', tools }] }
      }
      assert.equal(method, 'mcpServer/tool/call')
      assert.equal(params?.server, 'catalog')
      assert.deepEqual(params?.arguments, { bed: 'north' })
      assert.ok(typeof params?.tool === 'string' && Object.hasOwn(tools, params.tool))
      return { content: [{ type: 'text', text: params.tool }] }
    }
  }
  const session = { threadId, ended: false, connection, auth: { epoch: 1 } }
  const sessions = new Map([['chat', session]])
  return {
    ...createCodexMcpApps(sessions),
    replaceSession: (epoch = 1, listing = tools) => {
      tools = listing
      sessions.set('chat', { ...session, connection: { ...connection }, auth: { epoch } })
    }
  }
}

it('resolves only a unique suffix on the originating connection before checking visibility', async () => {
  const tools: Record<string, unknown> = {
    'garden.water': tool,
    'other.water': { ...tool, name: 'other.water', _meta: { ...identity, link_id: 'link-b' } },
    'garden.rainwater': { ...tool, name: 'garden.rainwater' }
  }
  const apps = app('connection', tools)
  const result = await apps.callTool('chat', call, source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'garden.water' }])
  const denied = /cannot call/
  await assert.rejects(apps.callTool('chat', call), denied)
  await assert.rejects(apps.callTool('chat', call, noLink), denied)
  tools['other.water'] = { ...hidden, name: 'other.water' }
  await assert.rejects(apps.callTool('chat', call, source), denied)
  tools['other.water'] = {
    ...tool,
    name: 'other.water',
    _meta: { ...identity, connector_id: 'connector-b' }
  }
  tools['garden.water'] = hidden
  await assert.rejects(apps.callTool('chat', call, source), denied)
  tools['garden.water'] = { ...tool, _meta: { ...identity, link_id: 'link-b' } }
  await assert.rejects(apps.callTool('chat', call, source), denied)
})

it('keeps exact lookup independent of capture and never falls back from a hidden exact key', async () => {
  const tools: Record<string, unknown> = { 'garden.water': tool }
  tools.water = { ...tool, name: 'water' }
  const apps = app('exact', tools)
  const named = { ...call, tool: 'garden.water' }
  const unreadable = async () => assert.fail('unexpected snapshot read')
  const exact = await apps.callTool('chat', call, unreadable)
  assert.deepEqual(exact.content, [{ type: 'text', text: 'water' }])
  const expected = [{ type: 'text', text: 'garden.water' }]
  assert.deepEqual((await apps.callTool('chat', named)).content, expected)
  assert.deepEqual((await apps.callTool('chat', named, noLink)).content, expected)
  tools.water = { ...hidden, name: 'water' }
  await assert.rejects(apps.callTool('chat', call, source), /cannot call/)
  delete tools.water
  assert.deepEqual((await apps.callTool('chat', call, source)).content, expected)
})

it('binds confirmation to the selected tool even when an exact key appears or disappears', async () => {
  const tools: Record<string, unknown> = { 'garden.water': write }
  const apps = app('refresh', tools)
  const prompt = { name: 'McpAppConfirmationRequired', tool: 'garden.water' }
  await assert.rejects(apps.callTool('chat', call, source), prompt)
  const result = await apps.callTool('chat', approvedAlias, source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'garden.water' }])

  await assert.rejects(apps.callTool('chat', call, source), prompt)
  tools.water = { ...write, name: 'water' }
  const exact = { ...prompt, tool: 'water' }
  await assert.rejects(apps.callTool('chat', approvedAlias, source), exact)
  await assert.rejects(apps.callTool('chat', call), exact)
  delete tools.water
  await assert.rejects(apps.callTool('chat', confirmed, source), prompt)
})

it('keeps other cards usable after many abandoned confirmations in the same chat', async () => {
  const apps = app('abandoned', { 'garden.water': write })
  const prompt = { name: 'McpAppConfirmationRequired', tool: 'garden.water' }
  for (let bed = 0; bed < 4096; bed++) {
    await assert.rejects(apps.callTool('chat', { ...call, arguments: { bed } }, source), prompt)
  }
  const another = { ...call, itemId: 'another' }
  await assert.rejects(apps.callTool('chat', another, source), prompt)
  const result = await apps.callTool('chat', { ...approvedAlias, itemId: 'another' }, source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'garden.water' }])
  const evicted = { ...approvedAlias, arguments: { bed: 0 } }
  await assert.rejects(apps.callTool('chat', evicted, source), /expired/)
})

it('offers a new approval after a cancelled alias is replaced by an exact name', async () => {
  const tools: Record<string, unknown> = { 'garden.water': write }
  const apps = app('cancelled', tools)
  const prompt = { name: 'McpAppConfirmationRequired', tool: 'garden.water' }
  await assert.rejects(apps.callTool('chat', call, source), prompt)
  tools.water = { ...write, name: 'water' }
  await assert.rejects(apps.callTool('chat', call, source), { ...prompt, tool: 'water' })
  // Even if the first dialog was still open, approving it cannot run the new exact tool.
  await assert.rejects(apps.callTool('chat', approvedAlias, source), { ...prompt, tool: 'water' })
  const result = await apps.callTool('chat', confirmed, source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'water' }])
})

it('keeps exact writes and read-only aliases available to clients that retry the original name', async () => {
  const tools: Record<string, unknown> = { 'garden.water': write }
  const apps = app('legacy', tools)
  const legacy = { ...call, retriesDisplayedName: false }
  await assert.rejects(apps.callTool('chat', legacy, source), /cannot confirm/)
  const exact = { ...legacy, tool: 'garden.water' }
  await assert.rejects(apps.callTool('chat', exact), {
    name: 'McpAppConfirmationRequired',
    tool: 'garden.water'
  })
  const result = await apps.callTool('chat', { ...exact, confirmed: true })
  assert.deepEqual(result.content, [{ type: 'text', text: 'garden.water' }])
  tools['garden.water'] = tool
  assert.deepEqual((await apps.callTool('chat', legacy, source)).content, result.content)
})

it('preserves a prompt across session replacement only for the same target and auth epoch', async () => {
  const tools: Record<string, unknown> = { 'garden.water': write }
  const apps = app('replacement', tools)
  const prompt = { name: 'McpAppConfirmationRequired', tool: 'garden.water' }
  await assert.rejects(apps.callTool('chat', call, source), prompt)
  apps.replaceSession()
  const result = await apps.callTool('chat', approvedAlias, source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'garden.water' }])

  await assert.rejects(apps.callTool('chat', call, source), prompt)
  apps.replaceSession(1, { ...tools, water: { ...write, name: 'water' } })
  await assert.rejects(apps.callTool('chat', approvedAlias, source), { ...prompt, tool: 'water' })

  await assert.rejects(apps.callTool('chat', call), { ...prompt, tool: 'water' })
  apps.replaceSession(2)
  await assert.rejects(apps.callTool('chat', confirmed), /expired/)
})
