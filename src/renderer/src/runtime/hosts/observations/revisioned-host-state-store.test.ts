import { expect, it, vi } from 'vitest'
import { createRevisionedHostStateStore } from './revisioned-host-state-store'

type Handlers = { onEvent: (state: unknown) => void; onError: (error: Error) => void }

// Else Add cancels a download that somebody else started after this window last looked.
it('tells an observer of its own subscription, not of an answer kept from an earlier one', () => {
  const streams: Handlers[] = []
  const store = createRevisionedHostStateStore<string, { revision: number }>({
    key: (subject) => subject,
    hostKey: (subject) => subject,
    subscribe: async (_subject, handlers) => {
      streams.push(handlers)
      return { unsubscribe: () => {} }
    }
  })
  const observe = () => {
    const answered = vi.fn()
    return { answered, release: store.observe('host', answered) }
  }
  const failed = observe()
  streams[0].onError(new Error('unreachable'))
  expect(failed.answered).toHaveBeenCalledTimes(1)
  failed.release()

  const first = observe()
  expect(first.answered).not.toHaveBeenCalled()
  streams[1].onEvent({ revision: 4 })
  expect(first.answered).toHaveBeenCalledTimes(1)
  const beside = observe()
  expect(beside.answered).toHaveBeenCalledTimes(1)
  beside.release()
  first.release()

  const later = observe()
  expect(store.read('host')).toMatchObject({ kind: 'known' })
  expect(later.answered).not.toHaveBeenCalled()
  streams[2].onEvent({ revision: 4 })
  expect(later.answered).toHaveBeenCalledTimes(1)
  later.release()
})
