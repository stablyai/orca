import { it, expect } from 'vitest'
import { McpAppPreviews } from './mcp-app-previews'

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
