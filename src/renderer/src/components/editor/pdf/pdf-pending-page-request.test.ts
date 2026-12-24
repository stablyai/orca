// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  isPdfPageRequestReadyForLiveSession,
  requestPdfPage,
  subscribePdfPageRequests
} from './pdf-page-request'
import { createPendingPdfPageRequest } from './pdf-pending-page-request'

it('cancels a waiting citation on navigation and does not replay it on remount', () => {
  const container = document.createElement('div')
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest()
  }
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, container, () => {})
  expect(pending.request.canApply()).toBe(true)
  const field = document.createElement('input')
  container.append(field)
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  expect(pending.request.canApply()).toBe(true)
  const text = document.createElement('span')
  container.append(text)
  text.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  const external = document.createElement('section')
  external.className = 'linkAnnotation'
  const externalLink = document.createElement('a')
  external.append(externalLink)
  container.append(external)
  externalLink.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(pending.request.canApply()).toBe(true)
  container.dispatchEvent(new WheelEvent('wheel'))
  expect(pending.request.canApply()).toBe(false)
  let delivered = false
  const unsubscribe = subscribePdfPageRequests('file', 'view', () => {
    delivered = true
  })
  expect(delivered).toBe(false)
  unsubscribe()
})

it('keeps the original pending across a remount and ignores an old completion', () => {
  const container = document.createElement('div')
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest()
  }
  requestPdfPage(original)
  const old = createPendingPdfPageRequest(original, container, () => {})
  old.detach()
  const replacement = createPendingPdfPageRequest(original, container, () => {})
  old.complete()
  expect(old.request.canApply()).toBe(false)
  expect(replacement.request.canApply()).toBe(true)
  let delivered = false
  const unsubscribe = subscribePdfPageRequests('file', 'view', () => {
    delivered = true
  })
  expect(delivered).toBe(true)
  replacement.complete()
  unsubscribe()
})

it('keeps a delayed read from replaying a page after user navigation', () => {
  const container = document.createElement('div')
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    reloadNonce: 2,
    canApply: beginLinkOpenRequest()
  }
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, container, () => {})
  expect(isPdfPageRequestReadyForLiveSession(pending.request, 1, false)).toBe(false)
  expect(isPdfPageRequestReadyForLiveSession(pending.request, 1, true)).toBe(true)
  expect(isPdfPageRequestReadyForLiveSession(pending.request, null, true)).toBe(false)
  container.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
  expect(isPdfPageRequestReadyForLiveSession(pending.request, 2, false)).toBe(false)
  expect(isPdfPageRequestReadyForLiveSession(pending.request, 1, true)).toBe(false)
  const control = { ...original, canApply: beginLinkOpenRequest() }
  expect(isPdfPageRequestReadyForLiveSession(control, 1, false)).toBe(false)
  expect(isPdfPageRequestReadyForLiveSession(control, 2, false)).toBe(true)
})

it('invalidates a waiting citation when a later link starts, even if it never opens', () => {
  const container = document.createElement('div')
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest()
  }
  requestPdfPage(original)
  let cleared = false
  const pending = createPendingPdfPageRequest(original, container, () => {
    cleared = true
  })
  beginLinkOpenRequest()
  expect(cleared).toBe(true)
  expect(pending.request.canApply()).toBe(false)
})

it('cancels a waiting citation when a PDF internal link is activated', () => {
  for (const keyboard of [false, true]) {
    const container = document.createElement('div')
    const layer = document.createElement('section')
    layer.className = 'linkAnnotation'
    layer.setAttribute('data-internal-link', '')
    const link = document.createElement('a')
    link.href = '#nameddest=section'
    layer.append(link)
    container.append(layer)
    const original = {
      fileId: 'file',
      viewStateId: 'view',
      page: 14,
      canApply: beginLinkOpenRequest()
    }
    requestPdfPage(original)
    const pending = createPendingPdfPageRequest(original, container, () => {})
    link.dispatchEvent(
      keyboard
        ? new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        : new Event('pointerdown', { bubbles: true })
    )
    expect(pending.request.canApply()).toBe(false)
  }
})
