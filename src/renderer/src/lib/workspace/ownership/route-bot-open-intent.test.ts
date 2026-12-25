// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { beginLinkOpenRequest, currentLinkOpenTurn } from '@/lib/links/link-open-request'
import { routeBotOpen } from './route-bot-open'

vi.mock('@/store/slices/editor/focus/editor-focus-reveal', () => ({
  cancelPendingEditorLineRevealFrames: () => {}
}))
vi.mock('./window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => false,
  isTabOwnedByThisWindow: () => false,
  routeWorkspaceSelectionToOwner: () => false
}))

afterEach(() => vi.unstubAllGlobals())

it('does not revoke a self-delivered citation but a later source link invalidates it', () => {
  const cancel = vi.fn(async () => {})
  const openBot = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('api', { ownership: { openBot, cancelPdfPageOpen: cancel } })
  const bot = { id: 'bot', hostId: 'local' as const, folderWorkspaceId: 'folder' }
  const target = {
    kind: 'file' as const,
    path: '/synthetic/report.pdf',
    pdfPage: 14,
    confined: true
  }
  beginLinkOpenRequest()
  expect(routeBotOpen(bot, target)).toBe(true)
  const sourceTurn = currentLinkOpenTurn()
  const selfDeliveryCurrent = beginLinkOpenRequest(undefined, sourceTurn)
  expect(cancel).not.toHaveBeenCalled()
  beginLinkOpenRequest()
  expect(selfDeliveryCurrent()).toBe(false)
  expect(routeBotOpen(bot, target)).toBe(true)
  const laterTurn = currentLinkOpenTurn()
  beginLinkOpenRequest()
  expect(cancel).toHaveBeenCalledWith(laterTurn)
})
