import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import {
  useMobileBrowserPageInputQueue,
  type MobileBrowserPageInput
} from './use-mobile-browser-page-input-queue'

it('preserves typing after a successful tap and discards edits for an unconfirmed target', async () => {
  const firstSend = Promise.withResolvers<boolean>()
  const fields = { a: '', b: '' }
  let target: keyof typeof fields = 'a'
  let pageInput!: MobileBrowserPageInput
  let root!: ReactTestRenderer

  function Queue() {
    pageInput = useMobileBrowserPageInputQueue({
      mountedRef: { current: true },
      sendText: async (text) => {
        if (text === 'first') {
          return firstSend.promise
        }
        fields[target] += text
        return true
      },
      sendKeypress: async () => true
    })
    return null
  }

  await act(async () => {
    root = create(createElement(Queue))
  })
  try {
    const first = pageInput.queue([{ text: 'first' }])
    const restOfA = pageInput.queue([{ text: 'still A' }])
    const tapB = pageInput.queue([
      {
        run: async () => {
          target = 'b'
          return true
        }
      }
    ])
    const textB = pageInput.queue([{ text: 'only B' }])
    const failedTap = pageInput.queue([{ run: async () => false }])
    const unsafeText = pageInput.queue([{ text: 'wrong target' }])

    firstSend.resolve(false)

    expect(await Promise.all([first, restOfA, tapB, textB, failedTap, unsafeText])).toEqual([
      false,
      false,
      true,
      true,
      false,
      false
    ])
    expect(fields).toEqual({ a: '', b: 'only B' })
  } finally {
    await act(async () => {
      root.unmount()
    })
  }
})
