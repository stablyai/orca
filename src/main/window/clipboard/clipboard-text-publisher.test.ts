import { expect, it } from 'vitest'
import { createSecretClipboardClearer } from './clipboard-secret-clear'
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

it('keeps confirmation slots available to another window when one sender saturates its share', async () => {
  const { publisher, writes } = fixture()
  const owner = new AbortController()
  const held = Promise.withResolvers<boolean>()
  const sender = { senderId: 1, signal: owner.signal }
  const first = Array.from({ length: 32 }, () =>
    publisher
      .publishText('A', 'ordinary', () => held.promise, sender)
      .then(
        () => true,
        () => false
      )
  )
  try {
    await publisher.publishText('B', 'ordinary', async () => true, {
      senderId: 2,
      signal: new AbortController().signal
    })
    expect(writes).toEqual(['B'])
    owner.abort()
    expect((await Promise.all(first)).filter(Boolean)).toHaveLength(16)
    await publisher.publishText('next', 'ordinary', async () => true, {
      senderId: 1,
      signal: new AbortController().signal
    })
    expect(writes).toEqual(['B', 'next'])
  } finally {
    held.resolve(false)
  }
})

it.each([70, 72])('orders older replies after Wayland helper exit %i', async (code) => {
  const submitted: string[] = []
  const publisher = createClipboardPublisher({
    isWayland: () => true,
    helperPath: () => 'fixture',
    run: async ({ input }) => {
      submitted.push(String(input))
      return {
        code: input === 'new' ? code : 0,
        signal: null,
        timedOut: false,
        stdout: '',
        stderr: ''
      }
    },
    clearCache: () => undefined,
    write: () => {
      throw new Error('Unexpected native write')
    },
    validate: async (text) => text
  })
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  const first = publisher.publishText('old', 'ordinary', () => {
    started.resolve()
    return answer.promise
  })
  await started.promise
  await expect(publisher.publishText('new', 'ordinary', async () => true)).rejects.toThrow(
    'Wayland clipboard write failed'
  )
  answer.resolve(true)
  await first
  expect(submitted).toEqual(code === 72 ? ['new', 'old'] : ['new'])
})

it('releases a closed sender behind a blocked publication without exceeding the global cap', async () => {
  const { publisher, writes } = fixture()
  const gate = Promise.withResolvers<void>()
  const busy = publisher.publish(0, () => gate.promise)
  const owners = [new AbortController(), new AbortController()]
  const held = owners.map((owner, senderId) =>
    Array.from({ length: 16 }, () =>
      publisher.publishText('closed', 'ordinary', async () => true, {
        senderId,
        signal: owner.signal
      })
    )
  )
  const third = { senderId: 3, signal: new AbortController().signal }
  await expect(
    publisher.publishText('excess', 'ordinary', async () => true, third)
  ).rejects.toThrow('Too many pending clipboard writes')
  owners[0].abort()
  await Promise.all(held[0])
  const next = publisher.publishText('next', 'ordinary', async () => true, third)
  owners[1].abort()
  gate.resolve()
  await Promise.all([busy, ...held[1], next])
  expect(writes).toEqual(['next'])
})

it('partitions retained text as well as request counts between senders', async () => {
  const { publisher, writes } = fixture()
  const owner = new AbortController()
  const sender = { senderId: 1, signal: owner.signal }
  const gate = Promise.withResolvers<boolean>()
  const held = publisher.publishText(
    'a'.repeat(8 * 1024 * 1024),
    'ordinary',
    () => gate.promise,
    sender
  )
  try {
    await expect(
      publisher.publishText('extra', 'ordinary', async () => true, sender)
    ).rejects.toThrow('Too many pending clipboard writes')
    await publisher.publishText('other', 'ordinary', async () => true, {
      senderId: 2,
      signal: new AbortController().signal
    })
    expect(writes).toEqual(['other'])
  } finally {
    gate.resolve(false)
    await held
  }
})

it.each(['link', 'same secret', 'failed'])(
  'rechecks deferred secret cleanup after a pending Wayland copy (%s)',
  async (outcome) => {
    let current = 'synthetic'
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const publisher = createClipboardPublisher({
      isWayland: () => true,
      helperPath: () => 'fixture',
      validate: async (text) => text,
      clearCache: () => {},
      write: () => {
        throw new Error('Unexpected native write')
      },
      run: async ({ input }) => {
        if (input !== '') {
          started.resolve()
          await release.promise
          if (outcome === 'failed') {
            throw new Error('before claim')
          }
        }
        current = String(input)
        return { code: 0, signal: null, timedOut: false, stdout: '', stderr: '' }
      }
    })
    let expire!: () => void
    const schedule = createSecretClipboardClearer({
      readText: async () => current,
      clear: publisher.clearIf,
      setTimer: (run) => {
        expire = run
      },
      clearTimer: () => {}
    })
    schedule(current)
    const copy =
      outcome === 'same secret'
        ? publisher.publishText(current, 'ordinary').then(() => schedule(current))
        : publisher.publishText('link', 'ordinary', async () => true)
    await started.promise
    expire()
    await new Promise<void>((resolve) => setImmediate(resolve))
    release.resolve()
    await (outcome === 'failed' ? expect(copy).rejects.toThrow('before claim') : copy)
    await publisher.publish(0, () => undefined)
    expect(current).toBe(outcome === 'failed' ? '' : outcome === 'link' ? 'link' : 'synthetic')
  }
)

it('keeps a pending confirmation when cleanup becomes stale during validation', async () => {
  let current = 'synthetic'
  const { publisher, writes } = fixture(async (text) => {
    if (text === '') {
      current = 'replacement'
    }
    return text
  })
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  const copy = publisher.publishText('link', 'ordinary', () => {
    started.resolve()
    return answer.promise
  })
  await started.promise
  await publisher.clearIf(async () => current === 'synthetic')
  answer.resolve(true)
  await copy
  expect(writes).toEqual(['link'])
})
