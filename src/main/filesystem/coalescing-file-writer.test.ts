import { describe, expect, it } from 'vitest'
import { CoalescingFileWriter } from './coalescing-file-writer'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

describe('CoalescingFileWriter', () => {
  it('waits for a newer generation after a superseded commit fails', async () => {
    const firstStarted = deferred<void>()
    const firstCommit = deferred<boolean>()
    const committed: string[] = []
    const writer = new CoalescingFileWriter<string>(async (state) => {
      committed.push(state)
      if (state === 'first') {
        firstStarted.resolve()
        return firstCommit.promise
      }
      return true
    })

    writer.save('first')
    await firstStarted.promise
    const landed = writer.landed()
    writer.save('second')
    firstCommit.resolve(false)

    await expect(landed).resolves.toBe(true)
    await writer.settled()
    expect(committed).toEqual(['first', 'second'])
  })
})
