import { expect, it } from 'vitest'
import { createClipboardPublisher } from './clipboard-text-publisher'

it('drops an invalidated queued write without losing the next clipboard operation', async () => {
  const writes: string[] = []
  const publisher = createClipboardPublisher({
    isWayland: () => false,
    helperPath: () => {
      throw new Error('Unexpected helper')
    },
    run: async () => {
      throw new Error('Unexpected subprocess')
    },
    clearCache: () => {},
    write: (text) => {
      writes.push(text)
    },
    validate: async (text) => text
  })
  const gate = Promise.withResolvers<void>()
  let current = true
  const busy = publisher.publish(0, () => gate.promise)
  const stale = publisher.publishText('old', 'ordinary', async () => current)
  const next = publisher.publishText('new', 'ordinary')
  current = false
  gate.resolve()
  await Promise.all([busy, stale, next])
  expect(writes).toEqual(['new'])
})
