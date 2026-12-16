import { it, expect } from 'vitest'
import { callBytes } from './mcp-app-snapshot'
import { McpAppPreviews, resolveMcpAppCompletion } from './mcp-app-previews'

it('never attaches a late preview after its row has completed', async () => {
  const previews = new McpAppPreviews()
  const app = {
    server: 's',
    tool: 't',
    snapshotPath: 'gone',
    documentPath: 'gone',
    resourceUri: 'ui://example'
  }
  const delayed = Promise.withResolvers<typeof app>()
  const attached: string[] = []
  previews.start(
    'a',
    () => delayed.promise,
    () => attached.push('a')
  )
  previews.start(
    'b',
    () => delayed.promise,
    () => attached.push('b')
  )
  const finished = previews.finish('a', null, 'cancelled', async () => null)
  delayed.resolve(app)
  await finished
  expect(attached).toEqual(['b'])
})

it('reserves the cancellation envelope before admitting a running snapshot', () => {
  const input = { text: 'x'.repeat(3145693) }
  expect(callBytes({ input, result: null })).toBeNull()
  const smaller = { text: input.text.slice(64) }
  expect(callBytes({ input: smaller, result: null })).not.toBeNull()
  const bytes = callBytes({
    input: smaller,
    result: { content: [{ type: 'text', text: 'y'.repeat(256) }] }
  })
  expect(bytes?.toString()).toContain('"cancelled":"The tool result exceeds the app size limit."')
})

it('terminates published previews on settlement or loss of the snapshot store', async () => {
  const previews = new McpAppPreviews()
  const app = {
    server: 's',
    tool: 't',
    snapshotPath: 'gone',
    documentPath: 'gone',
    resourceUri: 'ui://example',
    viewId: 'v',
    revision: 'running'
  }
  const seen: unknown[] = []
  for (const key of ['settled', 'lost']) {
    const attached = Promise.withResolvers<void>()
    previews.start(
      key,
      async () => app,
      (value) => {
        seen.push(value)
        attached.resolve()
      }
    )
    await attached.promise
  }
  const lost = await previews.finish('lost', { content: [] }, undefined, async () => null)
  previews.cancelAll()
  previews.cancelAll()
  expect(seen).toHaveLength(3)
  for (const terminal of [seen[2], lost]) {
    expect(terminal).toMatchObject({
      viewId: 'v',
      cancelled: true,
      revision: expect.not.stringMatching(/^running$/)
    })
  }
})

it('keeps background previews through root settlement and cancels them at session end', async () => {
  const previews = new McpAppPreviews()
  const cancelled: string[] = []
  for (const key of ['root', 'child']) {
    const ready = Promise.withResolvers<void>()
    previews.start(
      key,
      async () => ({
        server: 's',
        tool: 't',
        snapshotPath: 'missing',
        documentPath: 'missing',
        resourceUri: 'ui://demo'
      }),
      (app) => {
        if (app.cancelled) {
          cancelled.push(key)
        }
        ready.resolve()
      },
      key === 'child'
    )
    await ready.promise
  }
  previews.cancelAll('root')
  expect(cancelled).toEqual(['root'])
  expect(previews.current('child')).toBeDefined()
  previews.cancelAll('session')
  expect(cancelled).toEqual(['root', 'child'])
})

it('leaves the first completed row terminal when the final rewrite cannot land', async () => {
  const previews = new McpAppPreviews()
  const ready = Promise.withResolvers<void>()
  previews.start(
    'call',
    async () => ({
      server: 's',
      tool: 't',
      snapshotPath: 'missing',
      documentPath: 'missing',
      resourceUri: 'ui://demo',
      viewId: 'view',
      revision: 'running'
    }),
    () => ready.resolve()
  )
  await ready.promise
  const saved = previews.completing('call')
  if (!saved) {
    throw new Error('Missing completion')
  }
  const submitted = previews.finish('call', { content: [] }, undefined, async () => null)
  expect(saved.revision).not.toBe('running')
  expect(await resolveMcpAppCompletion(saved)).toMatchObject({ cancelled: true, viewId: 'view' })
  expect(await submitted).toEqual(saved)
})
