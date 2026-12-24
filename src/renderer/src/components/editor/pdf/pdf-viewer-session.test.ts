// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { pdfViewPositionCache } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  isPdfPageRequestReady,
  pdfPageSessionNonceAfterLoad,
  requestPdfPage
} from './pdf-page-request'
import { setup, settle } from './pdf-viewer-session-test-fixture'
import { createPendingPdfPageRequest } from './pdf-pending-page-request'
import { createOwnedPdfPageClaim } from './pdf-owner-page-claim'

it('restores and records after a cancelled or failed pending jump', async () => {
  for (const kind of ['missing', 'failure-before-loaded', 'failure-after-loaded']) {
    const { session, viewer, requests, request } = await setup()
    request(14)
    session.eventBus.dispatch('pagesinit', {})
    if (kind !== 'failure-before-loaded') {
      session.eventBus.dispatch('pagesloaded', {})
    }
    if (kind === 'missing') {
      beginLinkOpenRequest()
    } else {
      requests[0].reject()
    }
    await settle()
    if (kind === 'failure-before-loaded') {
      session.eventBus.dispatch('pagesloaded', {})
    }
    expect(viewer.destinations).toEqual([3])
    expect(requests[1].page).toBe(3)
    requests[1].resolve()
    await settle()
    expect(viewer.destinations).toEqual([3, 3])
    session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 4, top: 55, left: 0 } })
    session.dispose()
    expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 4, top: 55, left: 0 })
  }
})

it('waits for the requested reload and clamps against the replacement document', async () => {
  for (const replacementPages of [20, 5]) {
    const outgoing = await setup(5)
    outgoing.session.eventBus.dispatch('pagesinit', {})
    const canApply = beginLinkOpenRequest()
    const target = { fileId: 'file', viewStateId: 'view', page: 14, reloadNonce: 1, canApply }
    expect(isPdfPageRequestReady(target, 0)).toBe(false)
    expect(outgoing.requests).toHaveLength(0)
    outgoing.session.dispose()
    const incoming = await setup(replacementPages)
    expect(isPdfPageRequestReady(target, 1)).toBe(true)
    incoming.session.requestPage(target, () => {})
    incoming.session.eventBus.dispatch('pagesinit', {})
    const expected = replacementPages === 20 ? 14 : 5
    expect(incoming.requests[0].page).toBe(expected)
    incoming.requests[0].resolve()
    await settle()
    expect(incoming.viewer.destinations).toEqual([expected])
    incoming.session.dispose()
  }
})

it('ignores stale completions and restores only the latest requested page', async () => {
  const { session, viewer, requests, request } = await setup()
  request(14)
  session.eventBus.dispatch('pagesinit', {})
  session.eventBus.dispatch('pagesloaded', {})
  request(2)
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).toEqual([3])
  requests.at(-1)?.resolve()
  await settle()
  expect(viewer.destinations).toEqual([3, 2])
  session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 2, top: 5, left: 0 } })
  session.dispose()
  expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 2, top: 5, left: 0 })
  const reopened = await setup(20, false)
  reopened.session.eventBus.dispatch('pagesinit', {})
  reopened.session.eventBus.dispatch('pagesloaded', {})
  expect(reopened.requests[0].page).toBe(2)
  reopened.requests[0].resolve()
  await settle()
  expect(reopened.viewer.destinations).toEqual([2, 2])
  reopened.session.dispose()
})

it('does not let a late restore overwrite user input or a disposed session', async () => {
  for (const dispose of [false, true]) {
    const { session, viewer, requests, request, container } = await setup()
    request(14)
    session.eventBus.dispatch('pagesinit', {})
    session.eventBus.dispatch('pagesloaded', {})
    beginLinkOpenRequest()
    expect(viewer.destinations).toEqual([3])
    if (dispose) {
      session.dispose()
    } else {
      container.dispatchEvent(new Event('wheel'))
    }
    requests[1].resolve()
    await settle()
    expect(viewer.destinations).toEqual([3])
    if (!dispose) {
      session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 6, top: 10, left: 0 } })
      session.dispose()
      expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 6, top: 10, left: 0 })
    }
  }
})

it('retains a request for a replacement session when the disposed page load rejects', async () => {
  const outgoing = await setup()
  const canApply = beginLinkOpenRequest()
  const target = { fileId: 'file', viewStateId: 'view', page: 14, canApply }
  let completions = 0
  outgoing.session.requestPage(target, () => {
    completions += 1
  })
  outgoing.session.eventBus.dispatch('pagesinit', {})
  outgoing.session.dispose()
  outgoing.requests[0].reject()
  await settle()
  expect(completions).toBe(0)
  const incoming = await setup()
  incoming.session.requestPage(target, () => {
    completions += 1
  })
  incoming.session.eventBus.dispatch('pagesinit', {})
  incoming.requests[0].resolve()
  await settle()
  expect(incoming.viewer.destinations).toEqual([14])
  expect(completions).toBe(1)
  incoming.session.dispose()
})

it('keeps the live position when a jump is cancelled or rejected after restoration', async () => {
  for (const cancelled of [true, false]) {
    const { session, viewer, requests, request } = await setup()
    session.eventBus.dispatch('pagesinit', {})
    session.eventBus.dispatch('pagesloaded', {})
    requests[0].resolve()
    await settle()
    session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 8, top: 10, left: 0 } })
    request(14)
    if (cancelled) {
      beginLinkOpenRequest()
    } else {
      requests[1].reject()
      await settle()
    }
    expect(viewer.destinations).toEqual([3, 3])
    session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 9, top: 20, left: 0 } })
    session.dispose()
    expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 9, top: 20, left: 0 })
  }
})

it('waits for a reload unless the dirty draft explicitly skipped it', async () => {
  const { session, viewer, requests } = await setup(20)
  const target = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    reloadNonce: 2,
    canApply: () => true
  }
  expect(isPdfPageRequestReady(target, 1)).toBe(false)
  expect(pdfPageSessionNonceAfterLoad(1, 2, false)).toBe(1)
  expect(pdfPageSessionNonceAfterLoad(null, 2, true)).toBeNull()
  expect(isPdfPageRequestReady(target, pdfPageSessionNonceAfterLoad(1, 2, true))).toBe(true)
  session.requestPage(target, () => {})
  session.eventBus.dispatch('pagesinit', {})
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).toEqual([14])
  session.dispose()
})

it('cancels a delayed restore when an internal PDF link is activated', async () => {
  for (const keyboard of [false, true]) {
    const { session, viewer, requests, container } = await setup()
    session.eventBus.dispatch('pagesinit', {})
    session.eventBus.dispatch('pagesloaded', {})
    const layer = document.createElement('section')
    layer.className = 'linkAnnotation'
    layer.setAttribute('data-internal-link', '')
    const link = document.createElement('a')
    link.href = '#nameddest=section'
    layer.append(link)
    container.append(layer)
    link.addEventListener('click', (event) => {
      event.preventDefault()
      void viewer.linkService.goToDestination('section')
    })
    link.dispatchEvent(
      keyboard
        ? new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        : new Event('pointerdown', { bubbles: true })
    )
    link.click()
    requests[0].resolve()
    await settle()
    expect(viewer.destinations).toEqual([3])
    session.dispose()
  }
})

it('cancels a waiting citation when Find moves the reader', async () => {
  const container = document.createElement('div')
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest()
  }
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, container, () => {})
  const { session } = await setup(20, true, pending.complete)
  session.eventBus.dispatch('find', {})
  expect(pending.request.canApply()).toBe(false)
  session.dispose()
})

it('waits for an owner claim and never applies a denied or superseded jump', async () => {
  for (const outcome of ['deny', 'allow', 'input', 'dispose']) {
    const { session, viewer, requests, container } = await setup()
    const claim = Promise.withResolvers<boolean>()
    const target = {
      fileId: 'file',
      viewStateId: 'view',
      page: 14,
      canApply: beginLinkOpenRequest(),
      claim: () => claim.promise
    }
    let completed = 0
    session.requestPage(target, () => {
      completed += 1
    })
    session.eventBus.dispatch('pagesinit', {})
    requests[0].resolve()
    await settle()
    expect(viewer.destinations).toEqual([])
    if (outcome === 'input') {
      container.dispatchEvent(new Event('wheel'))
    }
    if (outcome === 'dispose') {
      session.dispose()
    }
    claim.resolve(outcome !== 'deny')
    await settle()
    if (outcome === 'allow') {
      expect(viewer.destinations).toEqual([14])
      expect(completed).toBe(1)
    } else if (outcome === 'deny') {
      expect(viewer.destinations).toEqual([3])
      expect(completed).toBe(1)
    } else {
      expect(viewer.destinations).toEqual([])
      expect(completed).toBe(outcome === 'input' ? 1 : 0)
    }
    session.dispose()
  }
})

it('ignores an old link service after session disposal', async () => {
  let navigations = 0
  const { session, viewer } = await setup(20, true, () => {
    navigations += 1
  })
  session.dispose()
  await viewer.linkService.goToDestination('section')
  expect(navigations).toBe(0)
})

it('releases a claimed page while hidden and reclaims once visible', async () => {
  let wake = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        wake = callback
      }
      observe() {}
      disconnect() {}
    }
  )
  try {
    const { session, viewer, requests, container } = await setup()
    const approval = Promise.withResolvers<boolean>()
    let claims = 0
    let releases = 0
    let finishes = 0
    const lease = createOwnedPdfPageClaim('synthetic', {
      onPdfPageOpenRevoked: () => () => {},
      claimPdfPageOpen: () => {
        claims += 1
        return claims === 1 ? approval.promise : Promise.resolve(true)
      },
      releasePdfPageClaim: async () => {
        releases += 1
      },
      finishPdfPageClaim: async () => {
        finishes += 1
      }
    })
    const target = {
      fileId: 'file',
      viewStateId: 'view',
      page: 14,
      canApply: beginLinkOpenRequest(),
      ...lease
    }
    session.requestPage(target, () => {})
    session.eventBus.dispatch('pagesinit', {})
    requests[0].resolve()
    await settle()
    Object.defineProperty(container, 'clientHeight', { value: 0, configurable: true })
    approval.resolve(true)
    await settle()
    await settle()
    expect(viewer.destinations).toEqual([])
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true })
    wake()
    requests[1].resolve()
    await settle()
    await settle()
    await settle()
    expect(viewer.destinations).toEqual([14])
    expect({ claims, releases, finishes }).toEqual({ claims: 2, releases: 1, finishes: 1 })
    session.dispose()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('releases an in-flight claim before a replacement session claims', async () => {
  const outgoing = await setup()
  const approval = Promise.withResolvers<boolean>()
  const released = Promise.withResolvers<void>()
  let claims = 0
  let releases = 0
  let finishes = 0
  const lease = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: () => () => {},
    claimPdfPageOpen: () => {
      claims += 1
      return claims === 1 ? approval.promise : Promise.resolve(true)
    },
    releasePdfPageClaim: async () => {
      releases += 1
      await released.promise
    },
    finishPdfPageClaim: async () => {
      finishes += 1
    }
  })
  const target = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...lease
  }
  let completed = 0
  outgoing.session.requestPage(target, () => {
    completed += 1
  })
  outgoing.session.eventBus.dispatch('pagesinit', {})
  outgoing.requests[0].resolve()
  await settle()
  outgoing.session.dispose()
  const incoming = await setup()
  incoming.session.requestPage(target, () => {
    completed += 1
  })
  incoming.session.eventBus.dispatch('pagesinit', {})
  incoming.requests[0].resolve()
  approval.resolve(true)
  await settle()
  await settle()
  expect(claims).toBe(1)
  expect(incoming.viewer.destinations).toEqual([])
  released.resolve()
  await settle()
  await settle()
  await settle()
  expect(outgoing.viewer.destinations).toEqual([])
  expect(incoming.viewer.destinations).toEqual([14])
  expect({ claims, releases, finishes }).toEqual({ claims: 2, releases: 1, finishes: 1 })
  expect(completed).toBe(1)
  incoming.session.dispose()
})
