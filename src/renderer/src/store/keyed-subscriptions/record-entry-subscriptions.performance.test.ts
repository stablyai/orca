import { expect, it } from 'vitest'
import { createChunkedStore } from '../create-chunked-store'
import {
  linkRecordWrite,
  replaceRecordEntries
} from '../record-transitions/keyed-record-transitions'
import { subscribeRecordEntry } from './record-entry-subscriptions'

type State = { byId: Record<string, number> }

// PR #65512 scoped notifications by field. Guard the 4K sidebar case with 52 mounted cards.
it('shares one field subscription and only visits the addressed ID', () => {
  const store = createChunkedStore<State>()(() => ({ byId: { 1: 0 } }))
  const subscribe = store.subscribeKeys
  let active = 0
  store.subscribeKeys = (keys, listener) => {
    active++
    const stop = subscribe(keys, listener)
    return () => {
      active--
      stop()
    }
  }
  const notified: string[] = []
  const stops = Array.from({ length: 52 }, (_, index) => {
    const id = String(index)
    return subscribeRecordEntry(store, 'byId', id, () => notified.push(id))
  })
  expect(active).toBe(1)
  let unrelatedReads = 0
  const next = linkRecordWrite(
    {
      get 1() {
        unrelatedReads++
        return 0
      },
      3: 1
    },
    store.getState().byId,
    ['3']
  )
  store.setState({ byId: next })
  expect(unrelatedReads).toBe(0)
  store.setState({ byId: { 1: 0, 3: 1, 4: 1 } }, true)
  store.setState({ byId: { 1: 0, 4: 1 } })
  expect(notified).toEqual(['3', '4', '3'])
  for (const stop of stops) {
    stop()
  }
  expect(active).toBe(0)
})

it('delivers the latest value once when an earlier listener writes before the next one runs', () => {
  const store = createChunkedStore<State>()(() => ({ byId: {} }))
  const observed: number[] = []
  subscribeRecordEntry(store, 'byId', 'a', () => {
    if (store.getState().byId.a === 1) {
      store.setState(({ byId }) => ({ byId: replaceRecordEntries(byId, [['a', 2]]) }))
    }
  })
  subscribeRecordEntry(store, 'byId', 'a', () => observed.push(store.getState().byId.a))
  store.setState({ byId: { a: 1 } })
  store.setState({ byId: { a: 3 } })
  expect(observed).toEqual([2, 3])
})
