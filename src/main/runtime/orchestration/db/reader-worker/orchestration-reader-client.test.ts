import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { readUntilAborted } from './orchestration-reader-client'

describe('readUntilAborted', () => {
  it('rejects immediately when already aborted and suppresses late rejections', async () => {
    const controller = new AbortController()
    const reason = new Error('deadline exceeded')
    controller.abort(reason)

    let rejectRead!: (error: Error) => void
    const lateRejectingRead = new Promise<string>((_resolve, reject) => {
      rejectRead = reject
    })

    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown): void => {
      unhandled.push(error)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      await expect(readUntilAborted(lateRejectingRead, controller.signal)).rejects.toBe(reason)
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)

      rejectRead(new Error('late worker failure'))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('removes the abort listener after the read resolves', async () => {
    const controller = new AbortController()

    await expect(readUntilAborted(Promise.resolve('rows'), controller.signal)).resolves.toBe('rows')
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('removes the abort listener after the read rejects', async () => {
    const controller = new AbortController()
    const failure = new Error('sqlite busy')

    await expect(readUntilAborted(Promise.reject(failure), controller.signal)).rejects.toBe(failure)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('rejects with signal.reason when aborted while the read is pending', async () => {
    const controller = new AbortController()
    const reason = new Error('timed out')
    const pending = new Promise<string>(() => {})

    const racing = readUntilAborted(pending, controller.signal)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)

    controller.abort(reason)
    await expect(racing).rejects.toBe(reason)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })
})
