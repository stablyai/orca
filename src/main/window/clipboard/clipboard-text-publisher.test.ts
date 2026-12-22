import { createClipboardCopyOrder } from './clipboard-copy-order'
import { resolve } from 'node:path'
import { writeFileToClipboard } from './clipboard-file-copy'
import { expect, it } from 'vitest'
import { createClipboardPublisher } from './clipboard-text-publisher'
import { createSecretClipboardClearer } from './clipboard-secret-clear'

function fixture(validate = async (text: string) => text, order = createClipboardCopyOrder()) {
  const writes: string[] = []
  const publisher = createClipboardPublisher(
    {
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
    },
    order
  )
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

it.each([70, 71, 79])('orders older replies after clipboard helper exit %i', async (code) => {
  const submitted: string[] = []
  const publisher = createClipboardPublisher({
    isWayland: () => true,
    helperPath: () => 'fixture',
    run: async ({ input }) => {
      submitted.push(String(input))
      return {
        code: input === 'old' ? 0 : code,
        signal: null,
        timedOut: false,
        stdout: '',
        stderr: ''
      }
    },
    clearCache: () => {},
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
  expect(submitted).toEqual(code === 79 ? ['new', 'old'] : ['new'])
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

it.each(['link', 'secret'])(
  'checks the actual text after a queued copy of %s',
  async (replacement) => {
    const { publisher, writes } = fixture()
    await publisher.publishText('secret')
    const copy = publisher.publishText(replacement)
    await publisher.clearIfMatches(async () => writes.at(-1) === 'secret')
    await copy
    expect(writes).toEqual(replacement === 'secret' ? ['secret', 'secret', ''] : ['secret', 'link'])
  }
)

it.each(['success', 'cancel', 'failure'])(
  'keeps pending approval after cleanup %s',
  async (outcome) => {
    const { publisher, writes } = fixture()
    await publisher.publishText('secret')
    const started = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<boolean>()
    const link = publisher.publishText('link', 'ordinary', () => {
      started.resolve()
      return answer.promise
    })
    await started.promise
    const cleanup = publisher.clearIfMatches(async () => {
      if (outcome === 'failure') {
        throw new Error('read failed')
      }
      return outcome === 'success'
    })
    await (outcome === 'failure' ? expect(cleanup).rejects.toThrow('read failed') : cleanup)
    answer.resolve(true)
    await link
    expect(writes).toEqual(outcome === 'success' ? ['secret', '', 'link'] : ['secret', 'link'])
  }
)

it.each(['timeout', 'invalid', 'path'])(
  'orders delayed Git against a later %s copy',
  async (outcome) => {
    const { publisher, writes } = fixture()
    await publisher.publishText('secret')
    const ticket = publisher.reserve()
    if (outcome === 'path') {
      await publisher.publishText('path')
    } else {
      const result = await publisher.publish(0, (onUncertainWrite) =>
        writeFileToClipboard(outcome === 'invalid' ? 'relative' : resolve('fixture'), {
          platform: 'win32',
          resolveFilePath: async (path) => ({ ok: true, path }),
          writeBuffer: () => {
            throw new Error('unexpected buffer')
          },
          runProcess: async () => ({
            code: null,
            signal: null,
            timedOut: true,
            stdout: '',
            stderr: ''
          }),
          onUncertainWrite
        })
      )
      expect(result.ok).toBe(false)
    }
    await publisher.clearIfMatches(async () => writes.at(-1) === 'secret')
    await publisher.publishText('link', 'ordinary', async () => true, {
      ticket,
      senderId: 1,
      signal: new AbortController().signal
    })
    expect(writes).toEqual(
      outcome === 'path'
        ? ['secret', 'path']
        : outcome === 'timeout'
          ? ['secret', '']
          : ['secret', '', 'link']
    )
  }
)

it('preserves a native copy made while an expiry read and an older approval are pending', async () => {
  const order = createClipboardCopyOrder()
  const { publisher, writes } = fixture(undefined, order)
  await publisher.publishText('secret')
  const confirming = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  const link = publisher.publishText('link', 'ordinary', () => {
    confirming.resolve()
    return answer.promise
  })
  await confirming.promise
  const reading = Promise.withResolvers<void>()
  const matches = Promise.withResolvers<boolean>()
  const clear = publisher.clearIfMatches(() => {
    reading.resolve()
    return matches.promise
  })
  await reading.promise
  writes.push('native')
  order.published()
  matches.resolve(true)
  answer.resolve(true)
  await Promise.all([clear, link])
  expect(writes).toEqual(['secret', 'native'])
})

it('rechecks the current text after an unavailable expiry read', async () => {
  const { publisher, writes } = fixture()
  const timers: (() => void)[] = []
  let unavailable = true
  const schedule = createSecretClipboardClearer({
    setTimer: (run) => timers.push(run),
    clearTimer: () => {},
    clearIfMatches: publisher.clearIfMatches,
    readText: async () => {
      if (unavailable) {
        unavailable = false
        throw new Error('unavailable')
      }
      return writes.at(-1) ?? ''
    }
  })
  await publisher.publishText('secret')
  schedule('secret')
  timers.shift()?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  timers.shift()?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(writes).toEqual(['secret', ''])
})

it('keeps the captured selection in order without replaying Copy after a Wayland clear', async () => {
  const order = createClipboardCopyOrder()
  const started = Promise.withResolvers<void>()
  const claim = Promise.withResolvers<void>()
  const writes: string[] = []
  const publisher = createClipboardPublisher(
    {
      isWayland: () => true,
      helperPath: () => 'fixture',
      run: async ({ input }) => {
        started.resolve()
        await claim.promise
        writes.push(String(input))
        return { code: 0, signal: null, timedOut: false, stdout: '', stderr: '' }
      },
      clearCache: () => {},
      write: () => {
        throw new Error('unexpected native write')
      },
      validate: async (text) => text
    },
    order
  )
  const clear = publisher.clearIfMatches(async () => true)
  await started.promise
  const sender = { id: 1 }
  const other = { id: 2 }
  const target = { copy: () => writes.push('live selection') }
  expect(order.copyNative(target)).toBe(false)
  const first = order.copyNative(target, sender)
  const latest = order.copyNative(target, sender)
  const newer = order.copyNative(target, other)
  claim.resolve()
  await clear
  if (typeof first !== 'number' || typeof latest !== 'number' || typeof newer !== 'number') {
    throw new Error('Expected reserved copies')
  }
  expect(order.takeSelection(sender, first)).toBe(false)
  expect(order.takeSelection(other, latest)).toBe(false)
  expect(order.takeSelection(other, newer)).toBe(true)
  expect(order.takeSelection(other, newer)).toBe(false)
  expect(order.takeSelection(sender, latest)).toBe(true)
  const commit = (ticket: number, senderId: number, text: string) =>
    publisher.publishText(text, 'ordinary', async () => true, {
      ticket,
      senderId,
      signal: new AbortController().signal
    })
  await commit(newer, other.id, 'newer')
  await commit(latest, sender.id, 'older')
  expect(writes).toEqual(['', 'newer'])
})
