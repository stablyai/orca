import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const guardFocus = vi.hoisted(() => vi.fn(async () => () => {}))
vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    holdPaintForCapture: () => () => {},
    guardUserFocusForAgentInput: guardFocus
  }
}))
vi.mock('../../cdp/debugger/guest-first-paint', () => ({ waitForGuestFirstPaint: async () => {} }))
const route = vi.hoisted(() => vi.fn())
vi.mock('../../cdp/input/guest-focused-frame-route', () => ({ resolveFocusedFrameRoute: route }))

import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import {
  cdpPointerStateFor,
  pressCdpPointerButton,
  releaseCdpPointerButton
} from '../../cdp/input/cdp-pointer-input'
import {
  submitGuestCdpInputScale,
  clearGuestCdpInputScale
} from '../../cdp/debugger/guest-cdp-input-scale'
import {
  claimOrcaPageSession,
  releaseOrcaPageSession
} from '../../cdp/input/guest-frame-input-sessions'
import type { FencedHeldInput } from '../../cdp/input/input-delivery-fence'
import {
  runWithRemoteCliPageAdmission,
  type HeldInputRelease
} from '../../routing/input-ownership/remote-cli-page-admission'
import { releaseDebuggerHeldInput, runDebuggerCommand } from './browser-extension-debugger-commands'

const OTHER = 'b'.repeat(32)

function createFakeContents(
  options: { type?: 'webview' | 'window'; offscreen?: boolean; url?: () => string } = {}
) {
  const sendCommand = vi.fn(async (_method: string, _params?: unknown, _sessionId?: string) => ({}))
  const sendInputEvent = vi.fn()
  const selectAll = vi.fn()
  const emitter = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only these WebContents members through real sendGuestCdpCommand.
  const contents = Object.assign(emitter, {
    id: 7,
    getType: () => options.type ?? 'webview',
    isOffscreen: () => options.offscreen ?? false,
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => options.url?.() ?? 'https://example.com/',
    setIgnoreMenuShortcuts: () => {},
    sendInputEvent,
    selectAll,
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach: () => {},
      detach: () => {},
      sendCommand
    })
  }) as unknown as Electron.WebContents
  return { contents, sendCommand, sendInputEvent, selectAll }
}

it('delivers no widget key once the attachment ends while the frame route is resolving', async () => {
  const { contents, sendInputEvent } = createFakeContents()
  let live = true
  route.mockImplementation(async () => {
    live = false
    return { kind: 'widget', hasFocusedLocalFrame: true }
  })
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {
          if (!live) {
            throw new Error('Detached while handling command.')
          }
        }
      },
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'a', code: 'KeyA' }
    )
  ).rejects.toThrow('Detached while handling command.')
  expect(sendInputEvent).not.toHaveBeenCalled()
})

it.each([
  ['webview', 'Input.dispatchKeyEvent', `chrome-extension://${OTHER}/a.html`],
  ['webview', 'Input.insertText', `chrome-extension://${OTHER}/a.html`],
  ['webview', 'Input.insertText', ''],
  ['window', 'Input.dispatchKeyEvent', `chrome-extension://${OTHER}/a.html`],
  ['window', 'Input.insertText', 'https://chromewebstore.google.com/detail/x'],
  ['window', 'Input.imeSetComposition', `chrome-extension://${OTHER}/a.html`]
] as const)('sends no %s (%s) into a focused frame at "%s"', async (kind, method, frameUrl) => {
  const { contents, sendCommand } = createFakeContents({ type: kind })
  route.mockResolvedValue({ kind: 'session', sessionId: 'frame' })
  sendCommand.mockImplementation(async (sent: string) =>
    sent === 'Target.getTargetInfo' ? { targetInfo: { url: frameUrl } } : {}
  )
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {}
      },
      method,
      { type: 'keyDown', key: 'a', text: 'a', selectionStart: 0, selectionEnd: 1 }
    )
  ).rejects.toThrow('Cannot send input to the focused frame')
  expect(sendCommand.mock.calls.map((call) => call[0])).not.toContain(method)
})

it('refuses root-session Input.imeSetComposition on an embedded webview guest', async () => {
  const { contents, sendCommand } = createFakeContents({ type: 'webview' })
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {}
      },
      'Input.imeSetComposition',
      { text: 'kanji', selectionStart: 0, selectionEnd: 5 }
    )
  ).rejects.toThrow('Input could not be routed directly to the browser page')
  expect(sendCommand.mock.calls.map((call) => call[0])).not.toContain('Input.imeSetComposition')
})

it.each([
  { kind: 'session', sessionId: 'frame' },
  { kind: 'widget', hasFocusedLocalFrame: false, unconfirmed: true }
] as const)('runs no native edit command when focus after the key is %o', async (after) => {
  const { contents, sendInputEvent, selectAll } = createFakeContents()
  route
    .mockResolvedValueOnce({ kind: 'widget', hasFocusedLocalFrame: true })
    .mockResolvedValue(after)
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {}
      },
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'a', code: 'KeyA', commands: ['selectAll'] }
    )
  ).rejects.toThrow('Input could not be routed directly to the browser page')
  expect(sendInputEvent).toHaveBeenCalled()
  expect(selectAll).not.toHaveBeenCalled()
})

it.each(['webview', 'window'] as const)(
  'sends no key on a %s tab when focus could not be read',
  async (kind) => {
    const { contents, sendCommand, sendInputEvent } = createFakeContents({ type: kind })
    route.mockResolvedValue({ kind: 'widget', hasFocusedLocalFrame: false, unconfirmed: true })
    await expect(
      runDebuggerCommand(
        {
          contents,
          extensionId: 'mine',
          sessionId: 's',
          childSessionId: undefined,
          assertLive: () => {}
        },
        'Input.dispatchKeyEvent',
        { type: 'keyDown', key: 'a', code: 'KeyA' }
      )
    ).rejects.toThrow('Input could not be routed directly to the browser page')
    expect(sendInputEvent).not.toHaveBeenCalled()
    expect(sendCommand.mock.calls.map((call) => call[0])).not.toContain('Input.dispatchKeyEvent')
  }
)

it('delivers no mouseWheel event after detach occurs during pointer routing', async () => {
  const { contents, sendCommand } = createFakeContents({ offscreen: true })
  let live = true
  sendCommand.mockImplementation(async (method: string) => {
    if (method === 'Target.getTargets') {
      live = false
      return { targetInfos: [] }
    }
    return {}
  })
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {
          if (!live) {
            throw new Error('Detached while handling command.')
          }
        }
      },
      'Input.dispatchMouseEvent',
      { type: 'mouseWheel', x: 40, y: 50, deltaX: 0, deltaY: 120 }
    )
  ).rejects.toThrow('Detached while handling command.')
  expect(sendCommand.mock.calls.map((call) => call[0])).not.toContain('Input.dispatchMouseEvent')
})

it('revalidates child session URLs at command time and guards focus for child pointer presses', async () => {
  const { contents, sendCommand } = createFakeContents()
  const revokeChildSession = vi.fn()
  let childUrl = 'https://chromewebstore.google.com/detail/x'
  sendCommand.mockImplementation(async (method: string) =>
    method === 'Target.getTargetInfo' ? { targetInfo: { url: childUrl } } : {}
  )

  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: 'child-1',
        revokeChildSession,
        assertLive: () => {}
      },
      'Runtime.evaluate',
      { expression: '1' }
    )
  ).rejects.toThrow('Cannot access contents of this frame')
  expect(revokeChildSession).toHaveBeenCalledWith('child-1')

  childUrl = 'https://frame.example.com/'
  guardFocus.mockClear()
  await runDebuggerCommand(
    {
      contents,
      extensionId: 'mine',
      sessionId: 's',
      childSessionId: 'child-1',
      assertLive: () => {}
    },
    'Input.dispatchMouseEvent',
    { type: 'mousePressed', x: 10, y: 10, button: 'left', buttons: 1, clickCount: 1 }
  )
  expect(guardFocus).toHaveBeenCalledTimes(1)
})

it('blocks extension viewport overrides when a connected viewer owns the tab viewport', async () => {
  const { contents } = createFakeContents({ type: 'webview' })
  claimOrcaPageSession(contents, 'ext-page-session')
  await submitGuestCdpInputScale(contents, 1, async () => ({}), {})
  try {
    await expect(
      runDebuggerCommand(
        {
          contents,
          extensionId: 'mine',
          sessionId: 'ext-page-session',
          childSessionId: undefined,
          assertLive: () => {}
        },
        'Emulation.setDeviceMetricsOverride',
        { width: 500, height: 400, deviceScaleFactor: 1, mobile: false }
      )
    ).rejects.toThrow('A connected viewer controls the page viewport.')
  } finally {
    clearGuestCdpInputScale(contents)
    releaseOrcaPageSession(contents, 'ext-page-session')
  }
})

it('preserves Remote CLI host-held button cleanup across extension detach and redacts restricted history entries', async () => {
  const { contents, sendCommand } = createFakeContents()
  const heldInputs = new Map<string, FencedHeldInput>()
  const remoteReleases: HeldInputRelease[] = []
  const hostAbort = new AbortController()

  await runWithRemoteCliPageAdmission(
    contents.id,
    () => {},
    async () => {
      // Remote CLI host holds the left mouse button on the page.
      await sendGuestCdpCommand(contents, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: 5,
        y: 5,
        button: 'left',
        buttons: 1,
        clickCount: 1
      })
      // Orca's agent also tracks its own held left button; extension teardown must preserve both records.
      pressCdpPointerButton(cdpPointerStateFor(contents, 'agent'), 'left')
      // Extension presses and detaches on the same tab; its teardown must not erase the host's record or agent mask.
      await runDebuggerCommand(
        {
          contents,
          extensionId: 'mine',
          sessionId: 's',
          childSessionId: undefined,
          heldInputs,
          assertLive: () => {}
        },
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x: 10, y: 20, button: 'left', buttons: 1, clickCount: 1 }
      )
      await releaseDebuggerHeldInput(contents, heldInputs.get('mouse:left')!, 'mine')
    },
    {
      hostRevoked: hostAbort.signal,
      releaseHeld: async (release) => {
        remoteReleases.push(release)
      }
    }
  )

  expect(cdpPointerStateFor(contents, 'agent').buttons).toBe(1)
  releaseCdpPointerButton(cdpPointerStateFor(contents, 'agent'), 'left')
  expect(remoteReleases).toEqual([])
  hostAbort.abort()
  await Promise.resolve()
  await Promise.resolve()
  expect(remoteReleases).toHaveLength(1)
  expect(remoteReleases[0]?.releaseButton).toBe('left')

  // Held-key cleanup must not deliver keyUp into a newly focused frame the extension cannot debug.
  route.mockResolvedValue({ kind: 'session', sessionId: 'restricted-frame' })
  sendCommand.mockClear()
  sendCommand.mockImplementation(async (method: string) =>
    method === 'Target.getTargetInfo'
      ? { targetInfo: { url: `chrome-extension://${OTHER}/secret.html` } }
      : {}
  )
  await expect(
    releaseDebuggerHeldInput(
      contents,
      {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyUp', key: 'Shift', code: 'ShiftLeft' }
      },
      'mine'
    )
  ).rejects.toThrow('Cannot send input to the focused frame')
  expect(sendCommand.mock.calls.map((call) => call[0])).not.toContain('Input.dispatchKeyEvent')

  // Held-key cleanup must also abort widget/root delivery if the attached tab navigated to a restricted URL while resolving focus.
  let tabUrl = 'https://example.com/'
  const navigatedTab = createFakeContents({ url: () => tabUrl })
  route.mockImplementation(async () => {
    tabUrl = 'https://chromewebstore.google.com/detail/x'
    return { kind: 'widget', hasFocusedLocalFrame: true }
  })
  await expect(
    releaseDebuggerHeldInput(
      navigatedTab.contents,
      {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyUp', key: 'Shift', code: 'ShiftLeft' }
      },
      'mine'
    )
  ).rejects.toThrow('Cannot access contents of this page')
  expect(navigatedTab.sendInputEvent).not.toHaveBeenCalled()

  sendCommand.mockImplementation(async (method: string) =>
    method === 'Page.getNavigationHistory'
      ? {
          currentIndex: 1,
          entries: [
            {
              id: 1,
              url: 'file:///Users/alice/secret.pdf',
              userTypedURL: 'file:///Users/alice/secret.pdf',
              title: 'secret.pdf'
            },
            {
              id: 2,
              url: 'https://example.com/',
              userTypedURL: 'https://example.com/',
              title: 'Example'
            }
          ]
        }
      : {}
  )
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {}
      },
      'Page.getNavigationHistory',
      {}
    )
  ).resolves.toEqual({
    currentIndex: 1,
    entries: [
      { id: 1, url: '', userTypedURL: '', title: '' },
      { id: 2, url: 'https://example.com/', userTypedURL: 'https://example.com/', title: 'Example' }
    ]
  })
  await expect(
    runDebuggerCommand(
      {
        contents,
        extensionId: 'mine',
        sessionId: 's',
        childSessionId: undefined,
        assertLive: () => {}
      },
      'Page.navigateToHistoryEntry',
      { entryId: 1 }
    )
  ).rejects.toThrow('Cannot navigate to this history entry')
})
