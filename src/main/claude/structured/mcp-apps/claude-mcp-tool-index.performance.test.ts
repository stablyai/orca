// Perf contract for STA-28296 (#68611): defer MCP tool-index projection until lookup and avoid O(servers * tools) scans.

import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex } from './claude-mcp-tool-index'

function makeMcp(status: () => Promise<McpServerStatus[]>): ClaudeMcpControls {
  return {
    status,
    reconnect: async () => {},
    toggle: async () => {},
    authenticate: async () => ({}),
    submitOAuthCallbackUrl: async () => {},
    readResource: async () => ({ contents: [] }),
    callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] })
  }
}

function makeTrackedStatuses(
  serverCount: number,
  toolsPerServer: number,
  visibility: string[],
  counts: { toolsReads: number; toolNameReads: number },
  extraServers: readonly string[] = []
): McpServerStatus[] {
  const servers: McpServerStatus[] = Array.from({ length: serverCount }, (_, s) => {
    const tools = Array.from({ length: toolsPerServer }, (_, t) => {
      const name = `tool_${t}`
      const meta =
        s === 0 && t === 0 ? { ui: { resourceUri: 'ui://apps/dataviz', visibility } } : undefined
      return {
        get name() {
          counts.toolNameReads += 1
          return name
        },
        _meta: meta
      }
    })
    return {
      name: `server-${s}`,
      status: 'connected' as const,
      get tools() {
        counts.toolsReads += 1
        return tools
      }
    }
  })
  for (const name of extraServers) {
    servers.push({ name, status: 'connected', tools: [] })
  }
  return servers
}

afterEach(() => {
  vi.useRealTimers()
})

it('skips tool-index projection on slash-command refreshes and projects lazily once on first lookup', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)

  const counts = { toolsReads: 0, toolNameReads: 0 }
  let visibility = ['app']
  let statusCalls = 0
  const index = claudeMcpToolIndex(
    makeMcp(() => {
      statusCalls += 1
      return Promise.resolve(makeTrackedStatuses(20, 25, visibility, counts))
    })
  )

  // 20 slash-command menu refreshes with no MCP app lookups must not project the tool index.
  for (let i = 0; i < 20; i++) {
    await index.refresh()
  }
  expect(statusCalls).toBe(20)
  expect(counts.toolsReads).toBe(0)
  expect(counts.toolNameReads).toBe(0)

  // First lookup materializes the latest cached snapshot once without issuing a new status call.
  const first = await index.lookup('mcp__server-0__tool_0')
  expect(first).toMatchObject({
    server: 'server-0',
    tool: 'tool_0',
    callableByApp: true,
    app: { resourceUri: 'ui://apps/dataviz' }
  })
  expect(statusCalls).toBe(20)
  expect(counts.toolsReads).toBe(20)

  // Subsequent cached lookups reuse the materialized index with zero additional projections.
  for (let i = 0; i < 20; i++) {
    expect((await index.lookup('mcp__server-0__tool_0'))?.callableByApp).toBe(true)
  }
  expect(statusCalls).toBe(20)
  expect(counts.toolsReads).toBe(20)

  // Past STATUS_REFRESH_MS, a fresh lookup returns immediately and defers background projection until read.
  vi.advanceTimersByTime(10_000)
  visibility = ['model']
  const stale = await index.lookup('mcp__server-0__tool_0', true)
  expect(stale?.callableByApp).toBe(true)
  expect(statusCalls).toBe(20)

  await vi.runOnlyPendingTimersAsync()
  expect(statusCalls).toBe(21)
  expect(counts.toolsReads).toBe(20)

  const updated = await index.lookup('mcp__server-0__tool_0', true)
  expect(updated?.callableByApp).toBe(false)
  expect(statusCalls).toBe(21)
  expect(counts.toolsReads).toBe(40)
})

it('projects a large server/tool set without an O(servers * tools) prefix scan', async () => {
  const counts = { toolsReads: 0, toolNameReads: 0 }
  const statuses = makeTrackedStatuses(50, 20, ['app'], counts, ['server-0__child'])
  const index = claudeMcpToolIndex(makeMcp(() => Promise.resolve(statuses)))

  const originalStartsWith = String.prototype.startsWith
  let startsWithCalls = 0
  String.prototype.startsWith = function (...args: Parameters<string['startsWith']>) {
    startsWithCalls += 1
    return originalStartsWith.apply(this, args)
  }
  try {
    await index.refresh()
    const entry = await index.lookup('mcp__server-0__tool_0')
    expect(entry).toMatchObject({ server: 'server-0', tool: 'tool_0', callableByApp: true })
  } finally {
    String.prototype.startsWith = originalStartsWith
  }

  // O(S * T) would execute >50,000 prefix comparisons for 51 servers x 1,000 tools.
  expect(startsWithCalls).toBeLessThanOrEqual(200)
})
