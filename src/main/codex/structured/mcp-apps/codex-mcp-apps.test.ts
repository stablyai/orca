import assert from 'node:assert/strict'
import { it } from 'vitest'
import { createCodexMcpApps } from './codex-mcp-apps'

const short = 'audio-embed-session'
const qualified = 'suno.audio-embed-session'
const identity = { connector_id: 'suno-connector', link_id: 'link-a' }
const source = {
  name: 'suno.audio-wait',
  _meta: { ...identity, ui: { resourceUri: 'ui://suno/player.html' } }
}
const session = {
  name: qualified,
  _meta: { ...identity, ui: { visibility: ['app'] } },
  annotations: { readOnlyHint: true }
}
const call = { server: 'codex_apps', tool: short, arguments: { id: 'song' } }

function player(threadId: string, tools: Record<string, unknown>) {
  const connection = {
    closed: false,
    async request(method: string, params?: Record<string, unknown>) {
      if (method === 'mcpServerStatus/list') {
        return { data: [{ name: 'codex_apps', tools }] }
      }
      if (
        method !== 'mcpServer/tool/call' ||
        !params ||
        params.threadId !== threadId ||
        params.server !== 'codex_apps' ||
        typeof params.tool !== 'string' ||
        !Object.hasOwn(tools, params.tool)
      ) {
        throw new Error('Unknown route')
      }
      return { content: [{ type: 'text', text: params.tool }] }
    }
  }
  return createCodexMcpApps(new Map([['chat', { threadId, ended: false, connection }]]))
}

it('routes a short Suno player name to the listed tool on the originating link', async () => {
  const apps = player('suno-qualified', { [qualified]: session })
  const result = await apps.callTool('chat', call, async () => source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'suno.audio-embed-session' }])
})

it('prefers the exact tool and never falls back from an ineligible match', async () => {
  const exact = { ...session, name: short }
  const apps = player('suno-exact', { [short]: exact, [qualified]: session })
  const result = await apps.callTool('chat', call, async () => source)
  assert.deepEqual(result.content, [{ type: 'text', text: 'audio-embed-session' }])
  const hidden = { ...exact, _meta: { ...identity, ui: { visibility: ['model'] } } }
  const blocked = player('suno-hidden', { [short]: hidden, [qualified]: session })
  await assert.rejects(blocked.callTool('chat', call, async () => source), /cannot call/)
  const foreign = { ...exact, _meta: { ...exact._meta, connector_id: 'other' } }
  const conflict = player('suno-conflict', { [short]: foreign, [qualified]: session })
  await assert.rejects(conflict.callTool('chat', call, async () => source), /cannot call/)
})

it('rejects a different Suno link even when a qualified name is already cached', async () => {
  const apps = player('suno-changed-link', { [qualified]: session })
  const named = { ...call, tool: qualified }
  await apps.callTool('chat', named, async () => source)
  const other = { ...source, _meta: { ...source._meta, link_id: 'link-b' } }
  await assert.rejects(apps.callTool('chat', named, async () => other), /cannot call/)
})
