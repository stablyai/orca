import { describe, expect, it } from 'vitest'
import {
  MCP_APP_VIEW_HTML_PAGE_CHARS,
  type McpAppViewRecord
} from '../../../shared/mcp-apps/mcp-app-view-record'
import type { McpAppToolAudience } from '../../../shared/mcp-apps/mcp-app-tool-ui'
import { McpAppViewBackendError, type McpAppViewBackend } from './mcp-app-view-backend'
import { callMcpAppViewTool, readMcpAppView } from './mcp-app-view-service'
import type { McpAppViewStore } from './mcp-app-view-store'

const URI = 'ui://fixture/view.html'

function memoryStore(
  ...records: McpAppViewRecord[]
): McpAppViewStore & { all: McpAppViewRecord[] } {
  const all = [...records]
  const find = (sessionId: string, callId: string): McpAppViewRecord | null =>
    all.find((record) => record.sessionId === sessionId && record.callId === callId) ?? null
  return {
    all,
    read: async (sessionId, callId) => find(sessionId, callId),
    removeSession: async () => undefined,
    update: async (sessionId, callId, change) => {
      const current = find(sessionId, callId)
      const next = change(current)
      if (next) {
        all.splice(current ? all.indexOf(current) : all.length, current ? 1 : 0, next)
      }
      return next ?? current
    }
  }
}

function record(extra: Partial<McpAppViewRecord> = {}): McpAppViewRecord {
  return {
    version: 1,
    sessionId: 'chat',
    callId: 'call-1',
    server: 'fixture',
    tool: 'show',
    resourceUri: URI,
    input: { start: 3 },
    result: { content: [], structuredContent: { count: 3 } },
    savedAt: 1,
    ...extra
  }
}

function backend(
  tools: Record<string, readonly McpAppToolAudience[]>,
  contents: unknown = [{ uri: URI, mimeType: 'text/html;profile=mcp-app', text: '<p>view</p>' }]
): McpAppViewBackend & { calls: string[]; reads: number } {
  const state: { calls: string[]; reads: number } = { calls: [], reads: 0 }
  return Object.assign(state, {
    canCallTools: true,
    canReadResources: true,
    readView: async () => {
      state.reads++
      return contents
    },
    readResource: async () => contents,
    listTools: async (server: string) =>
      server === 'fixture'
        ? Object.entries(tools).map(([name, visibility]) => ({
            name,
            ui: { resourceUri: URI, visibility }
          }))
        : [],
    callTool: async (server, tool, _args, access) => {
      state.calls.push(`${server}/${tool}${access.modelCanCall ? ' (checked)' : ''}`)
      if (tool === 'refused') {
        throw new McpAppViewBackendError('refused', 'The tool did not run: denied.')
      }
      return { content: [], structuredContent: { tool } }
    }
  })
}

const call = { sessionId: 'chat', callId: 'call-1' }

describe('MCP App view service', () => {
  it('lets a view call only tools of its own server that are open to views, and nothing else reaches the agent', async () => {
    const agent = backend({ add: ['app'], both: ['model', 'app'], model_only: ['model'], none: [] })
    const deps = { store: memoryStore(record()), backend: agent }
    const outcome = async (name: string): Promise<unknown> => {
      const answer = await callMcpAppViewTool(deps, { ...call, name })
      return answer.ok ? answer.result.structuredContent : answer.error
    }
    expect(await outcome('add')).toEqual({ tool: 'add' })
    expect(await outcome('both')).toEqual({ tool: 'both' })
    expect(await outcome('model_only')).toBe('not_allowed')
    expect(await outcome('none')).toBe('not_allowed')
    expect(await outcome('tool_of_another_server')).toBe('not_allowed')
    // Only a tool the model can call too goes through the agent's permission rules.
    expect(agent.calls).toEqual(['fixture/add', 'fixture/both (checked)'])
    expect(await callMcpAppViewTool(deps, { ...call, callId: 'unknown', name: 'add' })).toEqual({
      ok: false,
      error: 'not_found'
    })
    expect(await callMcpAppViewTool({ ...deps, backend: null }, { ...call, name: 'add' })).toEqual({
      ok: false,
      error: 'not_running'
    })
  })

  it('answers a refusal as the agent worded it, not as a failure of the view', async () => {
    const deps = { store: memoryStore(record()), backend: backend({ refused: ['app'] }) }
    expect(await callMcpAppViewTool(deps, { ...call, name: 'refused' })).toEqual({
      ok: false,
      error: 'refused',
      message: 'The tool did not run: denied.'
    })
  })

  it('reads the document through the agent once, then from the store with no agent running', async () => {
    const store = memoryStore(record())
    const agent = backend({ show: ['model', 'app'] })
    expect(await readMcpAppView({ store, backend: null }, call)).toEqual({
      ok: false,
      error: 'not_running'
    })
    const first = await readMcpAppView({ store, backend: agent }, call)
    expect(first).toMatchObject({
      ok: true,
      view: { html: '<p>view</p>', htmlLength: 11, input: { start: 3 }, canCallTools: true }
    })
    const atRest = await readMcpAppView({ store, backend: null }, call)
    expect(atRest).toMatchObject({
      ok: true,
      view: {
        html: '<p>view</p>',
        result: { structuredContent: { count: 3 } },
        canCallTools: false
      }
    })
    expect(agent.reads).toBe(1)
  })

  it('stores nothing as the document when the resource is not an MCP App view', async () => {
    const store = memoryStore(record())
    const notHtml = backend({}, [{ uri: URI, mimeType: 'text/html', text: '<p>plain page</p>' }])
    expect(await readMcpAppView({ store, backend: notHtml }, call)).toEqual({
      ok: false,
      error: 'resource_unavailable'
    })
    expect(store.all[0]?.document).toBeUndefined()
  })

  it('hands a large document over in pages that add up to it', async () => {
    const html = `${'a'.repeat(MCP_APP_VIEW_HTML_PAGE_CHARS)}tail`
    const store = memoryStore(record({ document: { html } }))
    const first = await readMcpAppView({ store, backend: null }, call)
    const rest = await readMcpAppView(
      { store, backend: null },
      { ...call, htmlOffset: MCP_APP_VIEW_HTML_PAGE_CHARS }
    )
    expect(first.ok && 'view' in first && first.view.htmlLength).toBe(html.length)
    expect(first.ok && 'view' in first && first.view.html.length).toBe(MCP_APP_VIEW_HTML_PAGE_CHARS)
    expect(rest).toEqual({ ok: true, htmlPage: 'tail' })
  })
})
