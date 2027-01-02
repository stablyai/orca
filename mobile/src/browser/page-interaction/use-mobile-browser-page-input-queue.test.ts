import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import {
  useMobileBrowserPageInputQueue,
  type MobileBrowserPageInput
} from './use-mobile-browser-page-input-queue'

it.each([
  {
    name: 'keeps text typed behind a tap that may have landed when an earlier send fails',
    firstTapLands: true,
    typingLostCalls: 0,
    settled: [false, false, true, true, true, true],
    fields: { a: '', b: 'only B', c: 'only C' }
  },
  {
    name: 'drops text and keys behind a tap that missed after an earlier send fails, up to the next tap',
    firstTapLands: false,
    typingLostCalls: 1,
    settled: [false, false, false, false, true, true],
    fields: { a: '', b: '', c: 'only C' }
  }
])('$name', async ({ firstTapLands, typingLostCalls, settled, fields: expectedFields }) => {
  const firstSend = Promise.withResolvers<boolean>()
  const fields = { a: '', b: '', c: '' }
  let target: keyof typeof fields = 'a'
  const submitted: string[] = []
  let typingLost = 0
  let pageInput!: MobileBrowserPageInput
  let root!: ReactTestRenderer

  function Queue() {
    pageInput = useMobileBrowserPageInputQueue({
      mountedRef: { current: true },
      refusesInput: () => false,
      sendText: async (text) => {
        if (text === 'first') {
          return firstSend.promise
        }
        fields[target] += text
        return true
      },
      sendKeypress: async () => {
        submitted.push(target)
        return true
      }
    })
    return null
  }

  await act(async () => {
    root = create(createElement(Queue))
  })
  pageInput.onTypingLost(() => {
    typingLost += 1
  })
  const firstTap = {
    run: async () => {
      target = firstTapLands ? 'b' : target
      return firstTapLands
    }
  }
  try {
    const results = [
      pageInput.queue([{ text: 'first' }]),
      pageInput.queue([{ text: 'still A' }]),
      pageInput.queue([firstTap]),
      pageInput.queue([{ text: 'only B' }, { key: 'Enter' }]),
      pageInput.queue([
        {
          run: async () => {
            target = 'c'
          }
        }
      ]),
      pageInput.queue([{ text: 'only C' }])
    ]

    firstSend.resolve(false)

    expect(await Promise.all(results)).toEqual(settled)
    expect(fields).toEqual(expectedFields)
    expect(submitted).toEqual(firstTapLands ? ['b'] : [])
    // The tap on C gave later typing a field.
    expect(typingLost).toBe(0)

    await pageInput.queue([{ text: 'first' }, firstTap])
    expect(typingLost).toBe(typingLostCalls)
  } finally {
    await act(async () => {
      root.unmount()
    })
  }
})

it('drops typing and Enter queued behind a missed tap even when no earlier send failed', async () => {
  const tapGate = Promise.withResolvers<boolean>()
  const fields = { a: 'hello', b: '' }
  let target: keyof typeof fields = 'a'
  const submitted: string[] = []
  let typingLost = 0
  let pageInput!: MobileBrowserPageInput
  let root!: ReactTestRenderer

  function Queue() {
    pageInput = useMobileBrowserPageInputQueue({
      mountedRef: { current: true },
      refusesInput: () => false,
      sendText: async (text) => {
        fields[target] += text
        return true
      },
      sendKeypress: async () => {
        submitted.push(target)
        return true
      }
    })
    return null
  }

  await act(async () => {
    root = create(createElement(Queue))
  })
  pageInput.onTypingLost(() => {
    typingLost += 1
  })
  try {
    const results = [
      pageInput.queue([{ run: () => tapGate.promise }]),
      pageInput.queue([{ text: 'secret' }, { key: 'Enter' }])
    ]

    tapGate.resolve(false)

    expect(await Promise.all(results)).toEqual([false, false])
    expect(fields).toEqual({ a: 'hello', b: '' })
    expect(submitted).toEqual([])
    expect(typingLost).toBe(1)
  } finally {
    await act(async () => {
      root.unmount()
    })
  }
})
