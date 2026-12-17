import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex } from './claude-mcp-tool-index'

function serverStatus(visibility: string[]): McpServerStatus[] {
  return [
    {
      name: 'datadog',
      status: 'connected',
      tools: [
        { name: 'get_metric', _meta: { ui: { resourceUri: 'ui://apps/dataviz' } } },
        { name: '_dd_gff', _meta: { ui: { visibility } } }
      ]
    }
  ]
}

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

afterEach(() => {
  vi.useRealTimers()
})

it('returns a cached entry before background revalidation starts and applies updated visibility once it settles', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)

  const events: string[] = []
  const revalidation = Promise.withResolvers<McpServerStatus[]>()
  let attempt = 0
  const index = claudeMcpToolIndex(
    makeMcp(() => {
      attempt += 1
      events.push(`status:${attempt}`)
      return attempt === 1 ? Promise.resolve(serverStatus(['app'])) : revalidation.promise
    })
  )

  await index.lookup('mcp__datadog__get_metric')

  // Past the refresh window, a fresh lookup returns the cached entry before revalidation runs.
  vi.advanceTimersByTime(10_000)
  const cached = await index.lookup('mcp__datadog___dd_gff', true)
  events.push('after-lookup')
  expect(cached?.callableByApp).toBe(true)

  await vi.runOnlyPendingTimersAsync()
  expect(events).toEqual(['status:1', 'after-lookup', 'status:2'])

  revalidation.resolve(serverStatus(['model']))
  await revalidation.promise

  const updated = await index.lookup('mcp__datadog___dd_gff', true)
  expect(updated?.callableByApp).toBe(false)
})

it('awaits the replacement listing when invalidated in flight and ignores stale out-of-order listings', async () => {
  const first = Promise.withResolvers<McpServerStatus[]>()
  const second = Promise.withResolvers<McpServerStatus[]>()
  const third = Promise.withResolvers<McpServerStatus[]>()
  const fourth = Promise.withResolvers<McpServerStatus[]>()
  const listings = [first.promise, second.promise, third.promise, fourth.promise]
  let next = 0
  const index = claudeMcpToolIndex(makeMcp(() => listings[next++]!))

  const racingLookup = index.lookup('mcp__datadog___dd_gff')
  index.invalidate()
  first.resolve(serverStatus(['app']))
  second.resolve(serverStatus(['model']))

  expect((await racingLookup)?.callableByApp).toBe(false)

  // A newer refresh settling before an older concurrent listing must not be overwritten.
  const older = index.refresh()
  const newer = index.refresh()
  fourth.resolve(serverStatus(['model']))
  await newer
  third.resolve(serverStatus(['app']))
  await older

  expect((await index.lookup('mcp__datadog___dd_gff'))?.callableByApp).toBe(false)
})

it('preserves prefix shadowing, ambiguity, and duplicate-name rules during lazy projection', async () => {
  const statuses: McpServerStatus[] = [
    {
      name: 'a',
      status: 'connected',
      tools: [
        { name: 'ok' },
        { name: 'b__t' },
        { name: 'b__c__t' },
        { name: '_under' },
        { name: 'dup.tool' },
        { name: 'dup_tool' }
      ]
    },
    { name: 'a__b', status: 'connected', tools: [{ name: 't' }] },
    { name: 'a__b__c', status: 'connected', tools: [{ name: 't' }] },
    { name: 'a_', status: 'failed', tools: [{ name: 'under' }] },
    { name: 'foo.bar', status: 'connected', tools: [{ name: 'x' }] },
    { name: 'foo_bar', status: 'connected', tools: [{ name: 'y' }] }
  ]
  const index = claudeMcpToolIndex(makeMcp(() => Promise.resolve(statuses)))

  await index.refresh()

  expect(await index.lookup('mcp__a__ok')).toMatchObject({ server: 'a', tool: 'ok' })
  // Shadowed by listed server prefixes `a__b`, `a__b__c`, and disconnected `a_`.
  expect(await index.lookup('mcp__a__b__t')).toBeNull()
  expect(await index.lookup('mcp__a__b__c__t')).toBeNull()
  expect(await index.lookup('mcp__a___under')).toBeNull()
  // Duplicate normalized tool names on the same server and duplicate server prefixes are dropped.
  expect(await index.lookup('mcp__a__dup_tool')).toBeNull()
  expect(await index.lookup('mcp__foo_bar__x')).toBeNull()
  expect(await index.lookup('mcp__foo_bar__y')).toBeNull()
})

it('discards unprojected refreshed statuses on invalidate and reflects removed tools after refresh', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)

  let current = serverStatus(['app'])
  const index = claudeMcpToolIndex(makeMcp(() => Promise.resolve(current)))

  await index.refresh()
  index.invalidate()

  current = [{ name: 'datadog', status: 'connected', tools: [{ name: 'get_metric' }] }]
  expect(await index.lookup('mcp__datadog___dd_gff')).toBeNull()
  expect(await index.lookup('mcp__datadog__get_metric')).toMatchObject({
    server: 'datadog',
    tool: 'get_metric'
  })

  // A subsequent refresh that removes a previously cached tool must hide it on the next lookup.
  current = [{ name: 'datadog', status: 'connected', tools: [] }]
  await index.refresh()
  expect(await index.lookup('mcp__datadog__get_metric')).toBeNull()
})
