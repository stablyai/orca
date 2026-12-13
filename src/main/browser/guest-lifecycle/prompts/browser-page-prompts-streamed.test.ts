import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

import { addBrowserPagePromptViewer } from './browser-page-prompt-viewers'
import { openBrowserPagePrompt, respondToStreamedBrowserPagePrompt } from './browser-page-prompts'

function mockGuest(id: number): Electron.WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed and the navigation and destroyed events.
  const guest = new EventEmitter() as unknown as Electron.WebContents
  Object.assign(guest, { id, isDestroyed: () => false })
  return guest
}

it('lets only a device streaming the asking page answer its prompt', async () => {
  const page = mockGuest(301)
  const otherPage = mockGuest(302)
  const show = vi.fn()
  const close = vi.fn()
  addBrowserPagePromptViewer(page.id, { pairedDeviceId: 'laptop', show, close })
  addBrowserPagePromptViewer(otherPage.id, { pairedDeviceId: 'intruder', show() {}, close() {} })
  const settle = vi.fn()
  const opening = openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    target: 'stream-viewers',
    details: () => ({ origin: 'https://meet.example', permissions: ['camera'] }),
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle
  })
  expect(opening).toBe('prompting')
  const { requestId } = show.mock.calls[0][0]
  const answer = { requestId, answer: 'allow' }

  // A device streaming another page, or no paired device, can't answer it.
  expect(await respondToStreamedBrowserPagePrompt('intruder', answer)).toBe('rejected')
  expect(await respondToStreamedBrowserPagePrompt(undefined, answer)).toBe('rejected')
  expect(settle).not.toHaveBeenCalled()

  expect(await respondToStreamedBrowserPagePrompt('laptop', answer)).toBe('answered')
  expect(settle).toHaveBeenCalledWith('allow')
  expect(close).toHaveBeenCalledWith(requestId)
  expect(await respondToStreamedBrowserPagePrompt('laptop', answer)).toBe('rejected')
})

it('hides cookie-import prompts from bot-share teammates and rejects their answers', async () => {
  const page = mockGuest(303)
  const teammateShow = vi.fn()
  const ownerShow = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'teammate',
    ownerOnlyAllowed: false,
    show: teammateShow,
    close() {}
  })
  const prompt = {
    kind: 'cookie-import' as const,
    requester: page,
    target: 'stream-viewers' as const,
    details: () => ({ action: 'import' as const, sites: ['github.com'], sourceLabel: 'Chrome' }),
    parseAnswer: (v: unknown) => (v === 'allow' || v === 'deny' ? v : undefined),
    settle: vi.fn()
  }
  expect(openBrowserPagePrompt(prompt)).toBe('no-window')
  addBrowserPagePromptViewer(page.id, { pairedDeviceId: 'owner', show: ownerShow, close() {} })
  expect(openBrowserPagePrompt(prompt)).toBe('prompting')
  expect(teammateShow).not.toHaveBeenCalled()
  const ans = { requestId: ownerShow.mock.calls[0][0].requestId, answer: 'allow' }
  const reply = respondToStreamedBrowserPagePrompt
  expect(await reply('teammate', ans)).toBe('rejected')
  expect(await reply('owner', ans, { isBotShare: true })).toBe('rejected')
  expect(await reply('owner', ans)).toBe('answered')
})
