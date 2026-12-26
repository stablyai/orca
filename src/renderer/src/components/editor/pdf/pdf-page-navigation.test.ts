// @vitest-environment happy-dom
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { expect, it, vi } from 'vitest'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { createOwnedPdfPageClaim } from '@/lib/editor/pdf/pdf-owner-page-claim'
import { createPdfPageNavigation } from './pdf-page-navigation'
import { isPdfPageRequestReady, requestPdfPage } from '@/lib/editor/pdf/pdf-page-request'
import { createPendingPdfPageRequest } from './pdf-pending-page-request'

function openDocument(pagesCount = 20) {
  const shown: number[] = []
  const loads = new Map<number, () => void>()
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientHeight', { value: 600 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation uses only these viewer members.
  const viewer = {
    pagesCount,
    getPageView: () => undefined,
    scrollPageIntoView: ({ pageNumber }: { pageNumber: number }) => shown.push(pageNumber),
    update: () => {}
  } as unknown as InstanceType<typeof PDFViewer>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation only loads pages from the document.
  const doc = {
    getPage: (page: number) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loaded page is only handed back to the viewer.
      new Promise((resolve) => loads.set(page, () => resolve({} as PDFPageProxy)))
  } as unknown as PDFDocumentProxy
  const navigation = createPdfPageNavigation(
    container,
    viewer,
    doc,
    () => {},
    () => {}
  )
  navigation.initialize()
  return { container, navigation, shown, load: (page: number) => loads.get(page)?.() }
}

const citation = (page: number) => ({
  fileId: 'file',
  viewStateId: 'view',
  page,
  canApply: beginLinkOpenRequest()
})

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

it('shows only the latest citation, and none once the reader or a newer link moves on', async () => {
  const { container, navigation, shown, load } = openDocument()
  navigation.request(citation(14), () => {})
  navigation.request(citation(2), () => {})
  load(2)
  await settle()
  load(14)
  await settle()
  expect(shown).toEqual([2])

  navigation.request(citation(5), () => {})
  beginLinkOpenRequest()
  load(5)
  await settle()
  expect(shown).toEqual([2])

  const original = citation(6)
  requestPdfPage(original)
  const pending = createPendingPdfPageRequest(original, container, () => {})
  navigation.request(pending.request, pending.complete)
  container.dispatchEvent(new Event('wheel'))
  load(6)
  await settle()
  expect(shown).toEqual([2])
  navigation.dispose()
})

it('waits for the reloaded document and stays inside its pages', async () => {
  const target = { ...citation(14), reloadNonce: 1 }
  expect(isPdfPageRequestReady(target, 0)).toBe(false)
  expect(isPdfPageRequestReady(target, 1)).toBe(true)
  const { navigation, shown, load } = openDocument(5)
  navigation.request(target, () => {})
  load(5)
  await settle()
  expect(shown).toEqual([5])
  navigation.dispose()
})

it('never shows a page revoked while its claim was being approved', async () => {
  const revoke = new Set<(handle: string) => void>()
  const approval = Promise.withResolvers<boolean>()
  const claim = createOwnedPdfPageClaim('cited', {
    onPdfPageOpenRevoked: (listener) => {
      revoke.add(listener)
      return () => revoke.delete(listener)
    },
    claimPdfPageOpen: () => approval.promise,
    releasePdfPageClaim: async () => {},
    finishPdfPageClaim: async () => {}
  })
  const { navigation, shown, load } = openDocument()
  navigation.request({ ...citation(14), ...claim }, () => {})
  load(14)
  await settle()
  revoke.forEach((listener) => listener('other'))
  expect(claim.isClaimValid()).toBe(true)
  revoke.forEach((listener) => listener('cited'))
  approval.resolve(true)
  await settle()
  expect(shown).toEqual([])
  expect(revoke.size).toBe(0)
  navigation.dispose()
})

it('hands a claim to the replacement document only after the old one released it', async () => {
  const firstApproval = Promise.withResolvers<boolean>()
  const release = Promise.withResolvers<void>()
  const claimPdfPageOpen = vi
    .fn<() => Promise<boolean>>()
    .mockReturnValueOnce(firstApproval.promise)
    .mockResolvedValue(true)
  const original = {
    ...citation(14),
    ...createOwnedPdfPageClaim('cited', {
      onPdfPageOpenRevoked: () => () => {},
      claimPdfPageOpen,
      releasePdfPageClaim: () => release.promise,
      finishPdfPageClaim: async () => {}
    })
  }
  requestPdfPage(original)
  const outgoing = openDocument()
  const pending = createPendingPdfPageRequest(original, outgoing.container, () => {})
  outgoing.navigation.request(pending.request, pending.complete)
  outgoing.load(14)
  await settle()
  outgoing.navigation.dispose()

  const incoming = openDocument()
  incoming.navigation.request(pending.request, pending.complete)
  incoming.load(14)
  firstApproval.resolve(true)
  await settle()
  expect(incoming.shown).toEqual([])
  release.resolve()
  await settle()
  expect(incoming.shown).toEqual([14])
  expect(outgoing.shown).toEqual([])
  incoming.navigation.dispose()
})
