// Review: a window page's prompts reach a streaming device only when the relay served that device's
// screencast of a page this desktop renders for a server, and never a bot-share viewer.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'

vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({ browserManager: {} }))

const { startScreencastViewerEvents } = await import('./browser-screencast-viewer-events')
const { noteRelayedHostedPageViewer } =
  await import('../../mobile-desktop-relay/relayed-hosted-page-viewers')
const { openBrowserPagePrompt, respondToStreamedBrowserPagePrompt } =
  await import('../../../browser/guest-lifecycle/prompts/browser-page-prompts')

function mockContents(id: number): Electron.WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed, send and the navigation and destroyed events.
  const contents = new EventEmitter() as unknown as Electron.WebContents
  Object.assign(contents, { id, isDestroyed: () => false, send: vi.fn() })
  return contents
}

function watch(
  guestId: number,
  browserPageId: string,
  viewer: { pairedDeviceId: string; isBotShare?: boolean }
) {
  const prompts: string[] = []
  startScreencastViewerEvents(
    { guestWebContentsId: guestId, browserPageId },
    { pagePrompts: 1 },
    {
      ...viewer,
      emit: (event: BrowserScreencastResult) => {
        if (event.type === 'pagePrompt') {
          prompts.push(event.request.requestId)
        }
      }
    }
  )
  return prompts
}

function askCamera(page: Electron.WebContents, browserPageId: string) {
  const settle = vi.fn()
  openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    target: { browserPageId, renderer: mockContents(page.id + 1000) },
    details: () => ({ origin: 'https://meet.example', permissions: ['camera'] }),
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle
  })
  return settle
}

it('asks the relayed client of a page this desktop renders, which may answer', async () => {
  noteRelayedHostedPageViewer('mac', 'relayed-page')
  const prompts = watch(501, 'relayed-page', { pairedDeviceId: 'mac' })
  const settle = askCamera(mockContents(501), 'relayed-page')
  expect(prompts).toHaveLength(1)
  expect(
    await respondToStreamedBrowserPagePrompt('mac', { requestId: prompts[0]!, answer: 'allow' })
  ).toBe('answered')
  expect(settle).toHaveBeenCalledWith('allow')
})

it("asks no bot-share or other viewer of the owner's own window page", () => {
  // A bot-share viewer, even of a page the relay served it, and a device the relay never served.
  noteRelayedHostedPageViewer('teammate', 'desk-page')
  const teammate = watch(503, 'desk-page', { pairedDeviceId: 'teammate', isBotShare: true })
  const viewer = watch(503, 'desk-page', { pairedDeviceId: 'phone' })
  const settle = askCamera(mockContents(503), 'desk-page')
  expect(teammate).toEqual([])
  expect(viewer).toEqual([])
  expect(settle).not.toHaveBeenCalled()
})
