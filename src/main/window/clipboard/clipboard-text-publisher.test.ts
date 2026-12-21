import { expect, it } from 'vitest'
import { createClipboardPublisher } from './clipboard-text-publisher'

function fixture(validate = async (text: string) => text) {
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
    validate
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
  let confirmationStarted = false
  const stale = publisher.publishText('old', 'ordinary', async () => {
    confirmationStarted = true
    return current
  })
  // Drain scheduled promise continuations while the preceding publication is still held.
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(confirmationStarted).toBe(false)
  current = false
  gate.resolve()
  await Promise.all([busy, stale])
  expect(confirmationStarted).toBe(true)
  expect(writes).toEqual([])
})

it.each(['declined', 'invalid', 'rejected', 'published'])(
  'keeps a pending copy in window A unless window B published (%s)',
  async (outcome) => {
    const { publisher, writes } = fixture(async (text) => {
      if (text === 'B' && outcome === 'invalid') {
        throw new Error('invalid')
      }
      return text
    })
    const started = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<boolean>()
    const first = publisher.publishText('A', 'ordinary', () => {
      started.resolve()
      return answer.promise
    })
    await started.promise
    const second = publisher.publishText('B', 'ordinary', async () => {
      if (outcome === 'rejected') {
        throw new Error('rejected')
      }
      return outcome === 'published'
    })
    await (outcome === 'invalid' || outcome === 'rejected'
      ? expect(second).rejects.toThrow(outcome)
      : second)
    answer.resolve(true)
    await first
    expect(writes).toEqual(outcome === 'published' ? ['B'] : ['A'])
  }
)

it('does not hold a valid copy behind another window awaiting consent', async () => {
  const { publisher, writes } = fixture()
  const answer = Promise.withResolvers<boolean>()
  const other = Promise.withResolvers<boolean>()
  const first = publisher.publishText('A', 'ordinary', () => answer.promise)
  const second = publisher.publishText('B', 'ordinary', () => other.promise)
  answer.resolve(true)
  await first
  expect(writes).toEqual(['A'])
  other.resolve(false)
  await second
  expect(writes).toEqual(['A'])
})

it('checks ownership again after an intervening file copy failed', async () => {
  const { publisher, writes } = fixture()
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  let current = true
  const first = publisher.publishText('A', 'ordinary', async () => {
    started.resolve()
    return current && (await answer.promise)
  })
  await started.promise
  const file = Promise.withResolvers<{ ok: boolean }>()
  const second = publisher.publish(0, () => file.promise)
  answer.resolve(true)
  current = false
  file.resolve({ ok: false })
  await Promise.all([first, second])
  expect(writes).toEqual([])
})
