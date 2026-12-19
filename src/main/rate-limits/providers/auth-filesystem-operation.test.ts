import { expect, it, vi } from 'vitest'
import { createAuthFilesystemOperation } from './auth-filesystem-operation'

const ordinary = String.raw`\\wsl.localhost\Ubuntu\home\one\auth.json`
const extended = String.raw`\\?\UNC\wsl$\ubuntu\home\two\auth.json`

it('drops an expired extended UNC read behind another home in the same distro', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const gate = Promise.withResolvers<void>()
  const first = createAuthFilesystemOperation(ordinary, () => gate.promise)
  try {
    const queued = createAuthFilesystemOperation(extended, async () => 'readable')
    const expired = expect(queued.wait(undefined, 100)).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(100)
    await expired
    expect(queued.cancelledBeforeStart).toBe(true)
    gate.resolve()
    await first.result
    await expect(
      createAuthFilesystemOperation(extended, async () => 'readable').wait()
    ).resolves.toBe('readable')
  } finally {
    gate.resolve()
    vi.useRealTimers()
  }
})

it('skips admitted Pi I/O when the last caller aborts before the read starts', async () => {
  const controller = new AbortController()
  const read = createAuthFilesystemOperation(extended, async () => 'unneeded', 'pi')
  const waiting = read.wait(controller.signal)
  controller.abort(new Error('cancelled'))
  await expect(waiting).rejects.toThrow('cancelled')
  await expect(read.result).rejects.toThrow('cancelled')
})

it('keeps an admitted Pi read for a second caller when the first aborts', async () => {
  const controller = new AbortController()
  const read = createAuthFilesystemOperation(extended, async () => 'shared', 'pi')
  const first = read.wait(controller.signal)
  const second = read.wait()
  controller.abort(new Error('cancelled'))
  await expect(first).rejects.toThrow('cancelled')
  await expect(second).resolves.toBe('shared')
})
