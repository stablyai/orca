import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  consumePendingBotOpen,
  pdfAuthority,
  resetBotOpenRoutingState,
  setPendingBotOpen
} from './bot-open-pending'

const documentNavigation = { isMainFrame: true, isSameDocument: false }

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  resetBotOpenRoutingState()
  vi.useRealTimers()
})

function queuePage(ignoreNextStart = false) {
  const sender = Object.assign(new EventEmitter(), { id: 42 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queueing reads only the id and lifecycle events.
  const owner = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    send: () => {}
  }) as unknown as WebContents
  const pdfPageHandle = pdfAuthority.begin(sender, 1)
  if (!pdfPageHandle) {
    throw new Error('Expected a handle')
  }
  vi.advanceTimersByTime(1_000)
  setPendingBotOpen(
    owner,
    {
      hostId: 'local',
      homeWorkspaceKey: 'folder:home',
      botId: 'bot',
      target: { kind: 'file', path: '/synthetic/report.pdf', pdfPage: 14, confined: true },
      pdfPageHandle
    },
    ignoreNextStart
  )
  return { sender, owner }
}

const fileOnly = {
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target: { kind: 'file', path: '/synthetic/report.pdf', confined: true }
}

it('still opens a queued file, without its page, once the page request lapses', () => {
  const expired = queuePage()
  vi.advanceTimersByTime(29_000)
  expect(consumePendingBotOpen(expired.owner)).toEqual(fileOnly)

  resetBotOpenRoutingState()
  const senderGone = queuePage()
  senderGone.sender.emit('destroyed')
  expect(consumePendingBotOpen(senderGone.owner)).toEqual(fileOnly)

  resetBotOpenRoutingState()
  const firstLoad = queuePage(true)
  firstLoad.owner.emit('did-start-navigation', documentNavigation)
  expect(consumePendingBotOpen(firstLoad.owner)?.target).toMatchObject({ pdfPage: 14 })

  resetBotOpenRoutingState()
  const ownerReplaced = queuePage(true)
  ownerReplaced.owner.emit('did-start-navigation', documentNavigation)
  ownerReplaced.owner.emit('did-start-navigation', documentNavigation)
  expect(consumePendingBotOpen(ownerReplaced.owner)).toEqual(fileOnly)
})

it('never opens a queued file its sender cancelled, even after the page request lapsed', () => {
  const cancelledFirst = queuePage()
  pdfAuthority.cancel(cancelledFirst.sender, 1)
  cancelledFirst.sender.emit('destroyed')
  expect(consumePendingBotOpen(cancelledFirst.owner)).toBeNull()

  resetBotOpenRoutingState()
  const lapsedFirst = queuePage()
  lapsedFirst.owner.emit('did-start-navigation', documentNavigation)
  pdfAuthority.cancel(lapsedFirst.sender, 1)
  expect(consumePendingBotOpen(lapsedFirst.owner)).toBeNull()
})
