// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  beginPdfReaderIntent,
  recordPdfReaderMovement,
  registerPdfReader
} from './pdf-reader-intent'
import { watchUserScrollInput } from './pdf-viewer-session-input'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'

it('records only a moved existing target across a delayed reveal and remount', async () => {
  const removeFirst = registerPdfReader('host-file', 'view-a')
  const removeSecond = registerPdfReader('other-file', 'view-b')
  const intent = beginPdfReaderIntent()
  beginLinkOpenRequest()
  const container = document.createElement('div')
  const stop = watchUserScrollInput(container, () => recordPdfReaderMovement('host-file', 'view-a'))
  const delayed = Promise.withResolvers<void>()
  const reveal = delayed.promise.then(() => ({
    target: intent.hasMoved('host-file', 'view-a'),
    unrelated: intent.hasMoved('other-file', 'view-b')
  }))
  container.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
  removeFirst()
  const removeRemount = registerPdfReader('host-file', 'view-a')
  delayed.resolve()
  expect(await reveal).toEqual({ target: true, unrelated: false })
  intent.dispose()
  stop()
  removeRemount()
  removeSecond()
})

it('keeps no-input and newer intents independent of stale records', () => {
  const unregister = registerPdfReader('file', 'view')
  const old = beginPdfReaderIntent()
  recordPdfReaderMovement('file', 'view')
  const next = beginPdfReaderIntent()
  old.dispose()
  expect(old.hasMoved('file', 'view')).toBe(true)
  expect(next.hasMoved('file', 'view')).toBe(false)
  recordPdfReaderMovement('other', 'view')
  expect(next.hasMoved('file', 'view')).toBe(false)
  next.dispose()
  unregister()
})
