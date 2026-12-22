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
  async function begin() {
    const request = await publisher.beginRemoteUrlCopy()
    if (request === null) {
      throw new Error('Unexpected cancellation before starting the lookup')
    }
    return request
  }
  return { publisher, writes, begin }
}

it('lets a newer text or file copy finish without waiting for Git or losing it to a late URL', async () => {
  const { publisher, writes, begin } = fixture()
  const first = await begin()
  await publisher.publishText('path', 'ordinary')
  await publisher.publishText('late link', 'ordinary', first)
  const second = await begin()
  await publisher.publish(0, () => writes.push('file'))
  await publisher.publishText('another late link', 'ordinary', second)
  expect(writes).toEqual(['path', 'file'])
})

it('only accepts the latest Explorer request once, even when Git finishes out of order', async () => {
  const { publisher, writes, begin } = fixture()
  const first = await begin()
  const last = await begin()
  await publisher.publishText('old', 'ordinary', first)
  await publisher.publishText('new', 'ordinary', last)
  await publisher.publishText('replay', 'ordinary', last)
  expect(writes).toEqual(['new'])
})

it('keeps a pending link eligible when the previous clipboard content expires', async () => {
  const { publisher, writes, begin } = fixture()
  const request = await begin()
  await publisher.publishText('', 'cleanup')
  await publisher.publishText('link', 'ordinary', request)
  expect(writes).toEqual(['', 'link'])
})

it('abandons a lookup waiting on the queue when a newer copy arrives', async () => {
  const { publisher, writes } = fixture()
  const gate = Promise.withResolvers<void>()
  const earlier = publisher.publish(0, () => gate.promise)
  const request = publisher.beginRemoteUrlCopy()
  const next = publisher.publishText('new')
  gate.resolve()
  await Promise.all([earlier, next])
  expect(await request).toBeNull()
  expect(writes).toEqual(['new'])
})
