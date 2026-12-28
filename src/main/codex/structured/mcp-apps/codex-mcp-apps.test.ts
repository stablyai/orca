import assert from 'node:assert/strict'
import { it } from 'vitest'
import { McpAppConfirmationRequired } from '../../../native-chat/mcp-apps/mcp-app-confirmation'
import { createCodexMcpApps } from './codex-mcp-apps'

const identity = { connector_id: 'connector-a', link_id: 'link-a' }
const source = async () => ({ name: 'garden.open', _meta: identity })
const call = {
  server: 'catalog',
  tool: 'water',
  arguments: { bed: 'north' },
  supportsAliasConfirmation: true
}
const noLink = async () => ({ _meta: { connector_id: 'connector-a' } })
const confirmed = { ...call, confirmed: true }
const exact = { ...call, tool: 'garden.water' }
const approvedExact = { ...exact, confirmed: true }
const expected = [{ type: 'text', text: 'garden.water' }]
const prompt = { name: 'McpAppConfirmationRequired', tool: 'garden.water' }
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
  const sessions = new Map([
    ['chat', session],
    ['other', { ...session }]
  ])
  return {
    ...createCodexMcpApps(sessions),
    changeListing: (listing: Record<string, unknown>) => {
      tools = listing
    },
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
  const unreadable = async () => assert.fail('unexpected snapshot read')
  const direct = await apps.callTool('chat', call, unreadable)
  assert.deepEqual(direct.content, [{ type: 'text', text: 'water' }])
  assert.deepEqual((await apps.callTool('chat', exact)).content, expected)
  assert.deepEqual((await apps.callTool('chat', exact, noLink)).content, expected)
  tools.water = { ...hidden, name: 'water' }
  await assert.rejects(apps.callTool('chat', call, source), /cannot call/)
  delete tools.water
  assert.deepEqual((await apps.callTool('chat', call, source)).content, expected)
})

async function approval(request: Promise<unknown>) {
  const error = await request.catch((reason: unknown) => reason)
  assert.ok(error instanceof McpAppConfirmationRequired)
  assert.equal(error.tool, 'garden.water')
  assert.ok(error.confirmationId)
  return { ...confirmed, confirmationId: error.confirmationId }
}

it('refreshes even a live session and never transfers a short approval to a new exact tool', async () => {
  const apps = app('refresh', { 'garden.water': write })
  const retry = await approval(apps.callTool('chat', call, source))
  apps.changeListing({ 'garden.water': write, water: { ...write, name: 'water' } })
  await assert.rejects(apps.callTool('chat', retry, source), /expired/)
  await assert.rejects(apps.callTool('chat', call), { ...prompt, tool: 'water' })
  const result = await apps.callTool('chat', confirmed)
  assert.deepEqual(result.content, [{ type: 'text', text: 'water' }])
})

it('bounds abandoned prompts per chat without displacing a different chat', async () => {
  const apps = app('abandoned', { 'garden.water': write })
  const retained = await approval(apps.callTool('chat', call, source))
  const evicted = await approval(apps.callTool('other', call, source))
  for (let bed = 0; bed < 4096; bed++) {
    await assert.rejects(apps.callTool('other', { ...call, arguments: { bed } }, source), prompt)
  }
  const fresh = await approval(apps.callTool('other', call, source))
  await assert.rejects(apps.callTool('other', evicted, source), /expired/)
  assert.deepEqual((await apps.callTool('other', fresh, source)).content, expected)
  assert.deepEqual((await apps.callTool('chat', retained, source)).content, expected)
})

it('keeps exact writes and read-only aliases available to paired clients', async () => {
  const tools: Record<string, unknown> = { 'garden.water': write }
  const apps = app('legacy', tools)
  const legacy = { ...call, supportsAliasConfirmation: false }
  await assert.rejects(apps.callTool('chat', legacy, source), /cannot confirm/)
  const named = { ...legacy, tool: 'garden.water' }
  await assert.rejects(apps.callTool('chat', named), prompt)
  const result = await apps.callTool('chat', { ...named, confirmed: true })
  assert.deepEqual(result.content, expected)
  tools['garden.water'] = tool
  assert.deepEqual((await apps.callTool('chat', legacy, source)).content, expected)
})

it('does not let a repeated prompt mask a replacement catalog or auth change', async () => {
  const apps = app('repeated', { 'garden.water': write })
  const first = await approval(apps.callTool('chat', call, source))
  apps.replaceSession()
  assert.deepEqual((await apps.callTool('chat', first, source)).content, expected)
  const retry = await approval(apps.callTool('chat', call, source))
  apps.replaceSession(2)
  await assert.rejects(apps.callTool('chat', retry, source), /expired/)
  const current = await approval(apps.callTool('chat', call, source))
  apps.replaceSession(2, { 'garden.water': write, water: { ...write, name: 'water' } })
  await assert.rejects(apps.callTool('chat', call, source), { ...prompt, tool: 'water' })
  await assert.rejects(apps.callTool('chat', current, source), /expired/)
})

it('consumes overlapping approvals independently, including against concurrent reuse', async () => {
  const apps = app('overlap', { 'garden.water': write })
  const first = await approval(apps.callTool('chat', call, source))
  await assert.rejects(apps.callTool('chat', exact), prompt)
  const second = await approval(apps.callTool('chat', call, source))
  const running = apps.callTool('chat', first, source)
  await assert.rejects(apps.callTool('chat', first, source), /expired/)
  assert.deepEqual((await running).content, expected)
  assert.deepEqual((await apps.callTool('chat', approvedExact)).content, expected)
  assert.deepEqual((await apps.callTool('chat', second, source)).content, expected)
  await assert.rejects(apps.callTool('chat', second, source), /expired/)
})

it('rejects missing and mismatched approvals even if the alias becomes read-only', async () => {
  const apps = app('scope', { 'garden.water': write })
  const retry = () => approval(apps.callTool('chat', call, source))
  await assert.rejects(apps.callTool('chat', confirmed, source), /expired/)
  await assert.rejects(apps.callTool('other', await retry(), source), /expired/)
  await assert.rejects(
    apps.callTool('chat', { ...(await retry()), itemId: 'other' }, source),
    /expired/
  )
  await assert.rejects(
    apps.callTool('chat', { ...(await retry()), arguments: {} }, source),
    /expired/
  )
  const old = await retry()
  apps.changeListing({ 'new.water': { ...tool, name: 'new.water' } })
  await assert.rejects(apps.callTool('chat', old, source), /expired/)
})

it('does not spend an earlier approval on a new connection with the same names', async () => {
  const apps = app('moved', { 'garden.water': write })
  const old = await approval(apps.callTool('chat', call, source))
  await assert.rejects(apps.callTool('chat', exact), prompt)
  const next = { ...identity, link_id: 'link-b' }
  const nextSource = async () => ({ name: 'garden.open', _meta: next })
  apps.replaceSession(1, { 'garden.water': { ...write, _meta: next } })
  const fresh = await approval(apps.callTool('chat', call, nextSource))
  await assert.rejects(apps.callTool('chat', old, nextSource), /expired/)
  assert.deepEqual((await apps.callTool('chat', fresh, nextSource)).content, expected)
})
