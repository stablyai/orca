// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  isPdfPageRequestReadyForLiveSession,
  requestPdfPage,
  subscribePdfPageRequests
} from './pdf-page-request'
import { createOwnedPdfPageClaim } from './pdf-owner-page-claim'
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

it('keeps revocation observed while a pending viewer remounts', () => {
  const notices = new Set<(handle: string) => void>()
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: (callback) => {
      notices.add(callback)
      return () => notices.delete(callback)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...claim
  }
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, document.createElement('div'), () => {})
  pending.detach()
  expect(notices.size).toBe(1)
  notices.forEach((notify) => notify('synthetic'))
  expect(notices.size).toBe(0)
  let delivered = false
  const stop = subscribePdfPageRequests('file', 'view', () => {
    delivered = true
  })
  expect(delivered).toBe(false)
  stop()
})

it('does not let an old viewer release or replace a newer observer', () => {
  const notices = new Set<(handle: string) => void>()
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: (callback) => {
      notices.add(callback)
      return () => notices.delete(callback)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...claim
  }
  requestPdfPage(original)
  let newerCompleted = 0
  const old = createPendingPdfPageRequest(original, document.createElement('div'), () => {})
  const newer = createPendingPdfPageRequest(original, document.createElement('div'), () => {
    newerCompleted += 1
  })
  old.request.releaseClaim?.()
  old.detach()
  old.complete()
  expect(notices.size).toBe(1)
  notices.forEach((notify) => notify('synthetic'))
  expect(newerCompleted).toBe(1)
  newer.detach()
  old.detach()
  expect(notices.size).toBe(0)
})

it('does not deliver a request already revoked at initial registration', () => {
  const notices = new Set<(handle: string) => void>()
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: (callback) => {
      notices.add(callback)
      return () => notices.delete(callback)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  claim.watchRevocation(() => {})
  notices.forEach((notify) => notify('synthetic'))
  let delivered = false
  const stop = subscribePdfPageRequests('file', 'view', () => {
    delivered = true
  })
  requestPdfPage({ fileId: 'file', viewStateId: 'view', page: 14, canApply: () => true, ...claim })
  expect(delivered).toBe(false)
  expect(notices.size).toBe(0)
  stop()
})

it('keeps a replacement claim behind a delayed release during remount', async () => {
  const release = Promise.withResolvers<void>()
  let claims = 0
  let releases = 0
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: () => () => {},
    claimPdfPageOpen: async () => {
      claims += 1
      return true
    },
    releasePdfPageClaim: async () => {
      releases += 1
      await release.promise
    },
    finishPdfPageClaim: async () => {}
  })
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...claim
  }
  requestPdfPage(original)
  const old = createPendingPdfPageRequest(original, document.createElement('div'), () => {})
  expect(await old.request.claim?.()).toBe(true)
  old.detach()
  const replacement = createPendingPdfPageRequest(original, document.createElement('div'), () => {})
  const claiming = replacement.request.claim?.()
  await Promise.resolve()
  await Promise.resolve()
  expect(claims).toBe(1)
  expect(releases).toBe(1)
  old.detach()
  release.resolve()
  expect(await claiming).toBe(true)
  expect(claims).toBe(2)
  replacement.complete()
})

it('releases a pending claim when the renderer is torn down', () => {
  const notices = new Set<(handle: string) => void>()
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: (callback) => {
      notices.add(callback)
      return () => notices.delete(callback)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  requestPdfPage({ fileId: 'file', viewStateId: 'view', page: 14, canApply: () => true, ...claim })
  expect(notices.size).toBe(1)
  window.dispatchEvent(new Event('pagehide'))
  expect(notices.size).toBe(0)
  let delivered = false
  const stop = subscribePdfPageRequests('file', 'view', () => {
    delivered = true
  })
  expect(delivered).toBe(false)
  stop()
})
