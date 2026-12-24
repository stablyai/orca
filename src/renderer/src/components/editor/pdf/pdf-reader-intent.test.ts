// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  beginPdfReaderIntent,
  recordPdfReaderMovement,
  preparePdfReaderIntent,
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

it('tracks a reader mounted and moved after an intent starts', () => {
  const intent = beginPdfReaderIntent()
  const remove = registerPdfReader('late-file', 'late-view')
  expect(intent.hasMoved('late-file', 'late-view')).toBe(false)
  recordPdfReaderMovement('late-file', 'late-view')
  remove()
  const remount = registerPdfReader('late-file', 'late-view')
  expect(intent.hasMoved('late-file', 'late-view')).toBe(true)
  expect(intent.hasMoved('late-file', 'other-view')).toBe(false)
  intent.dispose()
  remount()
})

it('keeps the owner intent through a nested open and stops tracking a superseded one', () => {
  let ownerCurrent = true
  const intent = beginPdfReaderIntent(() => ownerCurrent)
  ownerCurrent = false
  let nestedCurrent = true
  expect(preparePdfReaderIntent(intent, 14, () => nestedCurrent)).toBe(intent)
  const remove = registerPdfReader('file', 'view')
  recordPdfReaderMovement('file', 'view')
  expect(intent.hasMoved('file', 'view')).toBe(true)
  nestedCurrent = false
  const removeOther = registerPdfReader('other', 'view')
  recordPdfReaderMovement('other', 'view')
  expect(intent.hasMoved('other', 'view')).toBe(false)
  intent.dispose()
  remove()
  removeOther()
})

it('transfers preparation cleanup only to a valid nested turn', () => {
  let releases = 0
  const cleanup = () => {
    releases += 1
  }
  beginLinkOpenRequest()
  const intent = beginPdfReaderIntent(() => true, cleanup)
  intent.prepareNestedTurn()
  beginLinkOpenRequest()
  expect(releases).toBe(0)
  intent.transferCleanup()
  intent.dispose()
  expect(releases).toBe(0)
  const abandoned = beginPdfReaderIntent(() => true, cleanup)
  beginLinkOpenRequest()
  expect(releases).toBe(1)
  abandoned.dispose()
  expect(releases).toBe(1)
  beginPdfReaderIntent(() => true, cleanup)
  window.dispatchEvent(new Event('pagehide'))
  expect(releases).toBe(2)
})
