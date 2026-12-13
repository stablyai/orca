// QA: a relayed WSL host page asked for notifications; the Mac streaming it from the machine that
// renders it in a window showed no card, and the page was denied when the window's unseen card timed out.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

import { addBrowserPagePromptViewer } from './browser-page-prompt-viewers'
import {
  openBrowserPagePrompt,
  respondToBrowserPagePrompt,
  respondToStreamedBrowserPagePrompt
} from './browser-page-prompts'

function mockContents(id: number): Electron.WebContents & { send: ReturnType<typeof vi.fn> } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed, send and the navigation and destroyed events.
  const contents = new EventEmitter() as unknown as Electron.WebContents & {
    send: ReturnType<typeof vi.fn>
  }
  Object.assign(contents, { id, isDestroyed: () => false, send: vi.fn() })
  return contents
}

function askNotifications(page: Electron.WebContents, renderer: Electron.WebContents) {
  const settle = vi.fn()
  const opening = openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    // The machine renders the page in its own window for the WSL host.
    target: { browserPageId: `page-${page.id}`, renderer },
    details: () => ({ origin: 'https://app.example', permissions: ['notifications'] }),
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle
  })
  return { opening, settle }
}

it("asks a device streaming a page this desktop's window renders, and closes the window's card", async () => {
  const page = mockContents(401)
  const renderer = mockContents(402)
  const show = vi.fn()
  const close = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close
  })

  const { opening, settle } = askNotifications(page, renderer)
  expect(opening).toBe('prompting')
  expect(show).toHaveBeenCalledTimes(1)
  const { requestId } = show.mock.calls[0][0]
  expect(renderer.send).toHaveBeenCalledWith(
    'browser:page-prompt-requested',
    expect.objectContaining({ requestId })
  )

  expect(await respondToStreamedBrowserPagePrompt('mac', { requestId, answer: 'allow' })).toBe(
    'answered'
  )
  expect(settle).toHaveBeenCalledWith('allow')
  expect(renderer.send).toHaveBeenCalledWith('browser:page-prompt-closed', { requestId })
  expect(close).toHaveBeenCalledWith(requestId)
})

it("closes the streaming device's card when the window answers", async () => {
  const page = mockContents(403)
  const renderer = mockContents(404)
  const show = vi.fn()
  const close = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close
  })

  const { settle } = askNotifications(page, renderer)
  const { requestId } = show.mock.calls[0][0]
  expect(await respondToBrowserPagePrompt(renderer, { requestId, answer: 'block' })).toBe(
    'answered'
  )
  expect(settle).toHaveBeenCalledWith('block')
  expect(close).toHaveBeenCalledWith(requestId)
  expect(await respondToStreamedBrowserPagePrompt('mac', { requestId, answer: 'allow' })).toBe(
    'rejected'
  )
})

it('asks only the window when no device streams the page', () => {
  const page = mockContents(405)
  const renderer = mockContents(406)
  expect(askNotifications(page, renderer).opening).toBe('prompting')
  expect(renderer.send).toHaveBeenCalledWith(
    'browser:page-prompt-requested',
    expect.objectContaining({ kind: 'site-permission' })
  )
})

// Review: a teammate or bot-share viewer of the owner's own window page must not grant it camera,
// microphone or location on the owner's desktop.
it("asks no viewer but the window's own client, and refuses any other viewer's answer", async () => {
  const page = mockContents(407)
  const renderer = mockContents(408)
  const teammate = vi.fn()
  const viewer = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'teammate',
    ownerOnlyAllowed: false,
    show: teammate,
    close() {}
  })
  addBrowserPagePromptViewer(page.id, { pairedDeviceId: 'phone', show: viewer, close() {} })

  const { opening, settle } = askNotifications(page, renderer)
  expect(opening).toBe('prompting')
  expect(teammate).not.toHaveBeenCalled()
  expect(viewer).not.toHaveBeenCalled()
  const { requestId } = renderer.send.mock.calls[0][1]
  for (const device of ['teammate', 'phone']) {
    expect(await respondToStreamedBrowserPagePrompt(device, { requestId, answer: 'allow' })).toBe(
      'rejected'
    )
  }
  expect(
    await respondToStreamedBrowserPagePrompt(
      'teammate',
      { requestId, answer: 'allow' },
      { isBotShare: true }
    )
  ).toBe('rejected')
  expect(settle).not.toHaveBeenCalled()
})

// Review: a viewer's answer to an external-app prompt would launch the app on this desktop.
it('never asks a streaming client about launching an app on this desktop', async () => {
  const page = mockContents(409)
  const renderer = mockContents(410)
  const show = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close() {}
  })
  const settle = vi.fn()
  openBrowserPagePrompt({
    kind: 'external-app',
    requester: page,
    target: { browserPageId: 'page-409', renderer },
    details: () => ({ appName: 'Zoom', scheme: 'zoommtg', origin: null, rememberSite: null }),
    parseAnswer: (value) => (value === true || value === 'always' ? value : undefined),
    settle
  })
  expect(show).not.toHaveBeenCalled()
  const { requestId } = renderer.send.mock.calls[0][1]
  expect(await respondToStreamedBrowserPagePrompt('mac', { requestId, answer: true })).toBe(
    'rejected'
  )
  expect(settle).not.toHaveBeenCalled()
})

// Review: the window may ask before its client's stream registers.
it('asks the client when it starts streaming after the window asked', async () => {
  const page = mockContents(411)
  const renderer = mockContents(412)
  const details = vi.fn(() => ({
    origin: 'https://app.example',
    permissions: ['notifications' as const]
  }))
  const settle = vi.fn()
  openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    target: { browserPageId: 'page-411', renderer },
    details,
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle
  })
  const show = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close() {}
  })
  const { requestId } = renderer.send.mock.calls[0][1]
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ requestId }))
  // The window and the late client share one read of the details.
  expect(details).toHaveBeenCalledTimes(1)
  expect(await respondToStreamedBrowserPagePrompt('mac', { requestId, answer: 'allow' })).toBe(
    'answered'
  )
  expect(settle).toHaveBeenCalledWith('allow')
})

it("reads a window prompt's details once when its client is already streaming", () => {
  const page = mockContents(413)
  const renderer = mockContents(414)
  const show = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close() {}
  })
  const details = vi.fn(() => ({ origin: 'https://app.example', permissions: ['camera' as const] }))
  openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    target: { browserPageId: 'page-413', renderer },
    details,
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle: vi.fn()
  })
  expect(show).toHaveBeenCalledTimes(1)
  expect(details).toHaveBeenCalledTimes(1)
})

it('shows a client that starts streaming after the window answered nothing, and refuses its answer', async () => {
  const page = mockContents(415)
  const renderer = mockContents(416)
  const { settle } = askNotifications(page, renderer)
  const { requestId } = renderer.send.mock.calls[0][1]
  expect(await respondToBrowserPagePrompt(renderer, { requestId, answer: 'block' })).toBe(
    'answered'
  )
  const show = vi.fn()
  addBrowserPagePromptViewer(page.id, {
    pairedDeviceId: 'mac',
    windowPagePrompts: true,
    show,
    close() {}
  })
  expect(show).not.toHaveBeenCalled()
  expect(await respondToStreamedBrowserPagePrompt('mac', { requestId, answer: 'allow' })).toBe(
    'rejected'
  )
  expect(settle).toHaveBeenCalledTimes(1)
  expect(settle).toHaveBeenCalledWith('block')
})
