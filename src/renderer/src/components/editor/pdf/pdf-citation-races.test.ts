// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { beginLinkOpenRequest, currentLinkOpenTurn } from '@/lib/links/link-open-request'
import { requestPdfPage } from './pdf-page-request'
import { createPendingPdfPageRequest } from './pdf-pending-page-request'
import { createOwnedPdfPageClaim } from './pdf-owner-page-claim'
import { setup, settle } from './pdf-viewer-session-test-fixture'

it('abandons a claimed page when revocation arrives before a delayed positive reply', async () => {
  const handle = 'synthetic-handle'
  const listeners = new Set<(value: string) => void>()
  const reply = Promise.withResolvers<boolean>()
  const claimed = Promise.withResolvers<void>()
  const lease = createOwnedPdfPageClaim(handle, {
    onPdfPageOpenRevoked: (f) => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    claimPdfPageOpen: async (value) => {
      expect(value).toBe(handle)
      claimed.resolve()
      return await reply.promise
    },
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const { session, viewer, requests } = await setup()
  let complete = 0
  session.requestPage(
    { fileId: 'f', viewStateId: 'v', page: 14, canApply: () => true, ...lease },
    () => {
      complete += 1
    }
  )
  session.eventBus.dispatch('pagesinit', {})
  requests[0].resolve()
  await claimed.promise
  listeners.forEach((listener) => listener('other-handle'))
  expect(complete).toBe(0)
  listeners.forEach((listener) => listener(handle))
  expect(complete).toBe(1)
  reply.resolve(true)
  await settle()
  expect(viewer.destinations).not.toContain(14)
  expect(listeners.size).toBe(0)
  session.dispose()
})

it('does not repeat a delayed ordinary restore after text selection begins', async () => {
  const { session, viewer, requests, container } = await setup()
  session.eventBus.dispatch('pagesinit', {})
  session.eventBus.dispatch('pagesloaded', {})
  const text = document.createElement('span')
  container.append(text)
  text.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).toEqual([3])
  session.dispose()
})

it('settles a rejected or denied claim and removes its revocation listener', async () => {
  for (const rejects of [false, true]) {
    const listeners = new Set<(value: string) => void>()
    const lease = createOwnedPdfPageClaim('synthetic', {
      onPdfPageOpenRevoked: (f) => {
        listeners.add(f)
        return () => listeners.delete(f)
      },
      claimPdfPageOpen: async () => {
        if (rejects) {
          throw new Error('synthetic failure')
        }
        return false
      },
      releasePdfPageClaim: async () => {},
      finishPdfPageClaim: async () => {}
    })
    const { session, viewer, requests } = await setup()
    let complete = 0
    session.requestPage(
      { fileId: 'f', viewStateId: 'v', page: 14, canApply: () => true, ...lease },
      () => {
        complete += 1
      }
    )
    session.eventBus.dispatch('pagesinit', {})
    requests[0].resolve()
    for (let i = 0; i < 8; i++) {
      await settle()
    }
    expect(complete).toBe(1)
    expect(viewer.destinations).not.toContain(14)
    expect(listeners.size).toBe(0)
    session.dispose()
  }
})

it('abandons a revoked request while its page read remains pending', async () => {
  const listeners = new Set<(value: string) => void>()
  const lease = createOwnedPdfPageClaim('held', {
    onPdfPageOpenRevoked: (f) => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const { session, viewer, requests } = await setup()
  let complete = 0
  session.requestPage(
    { fileId: 'f', viewStateId: 'v', page: 14, canApply: () => true, ...lease },
    () => {
      complete += 1
    }
  )
  session.eventBus.dispatch('pagesinit', {})
  session.eventBus.dispatch('pagesloaded', {})
  listeners.forEach((f) => f('other'))
  expect(complete).toBe(0)
  listeners.forEach((f) => f('held'))
  expect(complete).toBe(1)
  expect(listeners.size).toBe(0)
  expect(viewer.destinations).toEqual([3])
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).not.toContain(14)
  session.dispose()
})

it('a later click supersedes a valid self delivery while its page is loading', async () => {
  beginLinkOpenRequest()
  const turn = currentLinkOpenTurn()
  const selfDelivery = beginLinkOpenRequest(undefined, turn)
  const { session, viewer, requests } = await setup()
  session.requestPage(
    { fileId: 'file', viewStateId: 'view', page: 14, canApply: selfDelivery },
    () => {}
  )
  session.eventBus.dispatch('pagesinit', {})
  beginLinkOpenRequest()
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).not.toContain(14)
  session.dispose()
})

it('keeps one listener while handing revocation to a later consumer', () => {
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
  let early = 0
  let later = 0
  claim.watchRevocation(() => {
    early += 1
  })
  claim.watchRevocation(() => {
    later += 1
  })
  expect(notices.size).toBe(1)
  notices.forEach((notify) => notify('unrelated'))
  expect(claim.isClaimValid()).toBe(true)
  notices.forEach((notify) => notify('synthetic'))
  expect({ early, later, active: notices.size }).toEqual({ early: 0, later: 1, active: 0 })
  claim.watchRevocation(() => {
    later += 1
  })
  expect(later).toBe(2)
})

it.each([true, false])(
  'keeps pending observation across document session replacement (revoked: %s)',
  async (revoked) => {
    const notices = new Set<(value: string) => void>()
    const claim = createOwnedPdfPageClaim('synthetic', {
      onPdfPageOpenRevoked: (f) => {
        notices.add(f)
        return () => notices.delete(f)
      },
      claimPdfPageOpen: async () => true,
      releasePdfPageClaim: async () => {},
      finishPdfPageClaim: async () => {}
    })
    const outgoing = await setup()
    const original = {
      fileId: 'file',
      viewStateId: 'view',
      page: 14,
      canApply: beginLinkOpenRequest(),
      ...claim
    }
    requestPdfPage(original)
    const pageRequestRef: { current: ReturnType<typeof createPendingPdfPageRequest> | null } = {
      current: null
    }
    pageRequestRef.current = createPendingPdfPageRequest(original, outgoing.container, () => {
      pageRequestRef.current = null
    })
    outgoing.session.requestPage(pageRequestRef.current.request, pageRequestRef.current.complete)
    outgoing.session.eventBus.dispatch('pagesinit', {})
    expect(outgoing.requests[0].page).toBe(14)
    outgoing.session.dispose()
    expect(notices.size).toBe(1)
    if (revoked) {
      notices.forEach((f) => f('synthetic'))
      expect(pageRequestRef.current).toBeNull()
    }
    const incoming = await setup()
    const pending = pageRequestRef.current
    if (pending) {
      incoming.session.requestPage(pending.request, pending.complete)
    }
    incoming.session.eventBus.dispatch('pagesinit', {})
    incoming.session.eventBus.dispatch('pagesloaded', {})
    expect(incoming.requests[0].page).toBe(revoked ? 3 : 14)
    incoming.requests[0].resolve()
    outgoing.requests[0].resolve()
    for (let i = 0; i < 6; i++) {
      await settle()
    }
    expect(incoming.viewer.destinations).toEqual(revoked ? [3, 3] : [14])
    expect(outgoing.viewer.destinations).toEqual([])
    expect(notices.size).toBe(0)
    incoming.session.dispose()
  }
)

it('serializes an in-flight release across replacement sessions sharing a pending observer', async () => {
  const firstClaim = Promise.withResolvers<boolean>()
  const release = Promise.withResolvers<void>()
  let claims = 0
  let releases = 0
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: () => () => {},
    claimPdfPageOpen: () => {
      claims += 1
      return claims === 1 ? firstClaim.promise : Promise.resolve(true)
    },
    releasePdfPageClaim: async () => {
      releases += 1
      await release.promise
    },
    finishPdfPageClaim: async () => {}
  })
  const outgoing = await setup()
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...claim
  }
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, outgoing.container, () => {})
  outgoing.session.requestPage(pending.request, pending.complete)
  outgoing.session.eventBus.dispatch('pagesinit', {})
  outgoing.requests[0].resolve()
  await settle()
  expect(claims).toBe(1)
  outgoing.session.dispose()
  const incoming = await setup()
  incoming.session.requestPage(pending.request, pending.complete)
  incoming.session.eventBus.dispatch('pagesinit', {})
  incoming.requests[0].resolve()
  firstClaim.resolve(true)
  for (let i = 0; i < 5; i++) {
    await settle()
  }
  expect(releases).toBe(1)
  expect(claims).toBe(1)
  expect(incoming.viewer.destinations).toEqual([])
  release.resolve()
  for (let i = 0; i < 5; i++) {
    await settle()
  }
  expect(claims).toBe(2)
  expect(incoming.viewer.destinations).toEqual([14])
  expect(outgoing.viewer.destinations).toEqual([])
  incoming.session.dispose()
})

it('does not let an older session detach the replacement observer', async () => {
  const notices = new Set<(handle: string) => void>()
  const claim = createOwnedPdfPageClaim('synthetic', {
    onPdfPageOpenRevoked: (f) => {
      notices.add(f)
      return () => notices.delete(f)
    },
    claimPdfPageOpen: async () => true,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const outgoing = await setup()
  const original = {
    fileId: 'file',
    viewStateId: 'view',
    page: 14,
    canApply: beginLinkOpenRequest(),
    ...claim
  }
  requestPdfPage(original)
  const old = createPendingPdfPageRequest(original, outgoing.container, () => {})
  outgoing.session.requestPage(old.request, old.complete)
  outgoing.session.eventBus.dispatch('pagesinit', {})
  const incoming = await setup()
  const next = createPendingPdfPageRequest(original, incoming.container, () => {})
  incoming.session.requestPage(next.request, next.complete)
  incoming.session.eventBus.dispatch('pagesinit', {})
  outgoing.session.dispose()
  old.detach()
  expect(notices.size).toBe(1)
  incoming.requests[0].resolve()
  outgoing.requests[0].resolve()
  for (let i = 0; i < 5; i++) {
    await settle()
  }
  expect(incoming.viewer.destinations).toEqual([14])
  expect(outgoing.viewer.destinations).toEqual([])
  expect(notices.size).toBe(0)
  incoming.session.dispose()
})
