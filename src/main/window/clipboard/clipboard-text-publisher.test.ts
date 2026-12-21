import { expect, it } from 'vitest'
import { createClipboardPublisher } from './clipboard-text-publisher'

function fixture() {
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
  return { publisher, writes }
}

it('lets unrelated writes pass a stalled confirmation without allowing a late overwrite', async () => {
  const { publisher, writes } = fixture()
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  const old = publisher.publishText('old', 'ordinary', () => {
    started.resolve()
    return answer.promise
  })
  await started.promise
  await publisher.publishText('new')
  answer.resolve(true)
  await old
  expect(writes).toEqual(['new'])
})

it('revalidates only after earlier publications complete', async () => {
  const { publisher, writes } = fixture()
  const gate = Promise.withResolvers<void>()
  let current = true
  const busy = publisher.publish(0, () => gate.promise)
  const stale = publisher.publishText('old', 'ordinary', async () => current)
  current = false
  gate.resolve()
  await Promise.all([busy, stale])
  expect(writes).toEqual([])
})
