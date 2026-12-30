import { afterEach, describe, expect, it, vi } from 'vitest'

const ORIGIN = 'https://example.test'

const state = vi.hoisted(() => ({
  remoteDriven: true,
  allowed: false,
  allowOrigin: 'https://example.test' as string | null,
  notified: vi.fn(),
  memory: { get: vi.fn(), set: vi.fn() }
}))

function originOf(url: string | null | undefined): string | null {
  if (!url) {
    return null
  }
  if (url.startsWith('file:')) {
    return 'file://'
  }
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

vi.doMock('../../desktop-browser-bridge/remote-cli-driven-workspaces', () => ({
  isRemoteCliDrivenGuest: () => state.remoteDriven
}))
vi.doMock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: { notifyPermissionDenied: state.notified }
}))
vi.doMock('../../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  protectBrowserGuestMedia: vi.fn(),
  registerBrowserSessionNotificationGrant: vi.fn()
}))
vi.doMock('./browser-media-access', () => ({
  hasSystemMediaAccess: () => true,
  requestSystemMediaAccess: async () => true
}))
vi.doMock('./browser-site-permission-memory', () => ({
  registerBrowserSessionSitePermissions: vi.fn(),
  savedBrowserSitePermissions: () => state.memory,
  sessionBrowserSitePermissions: () => state.memory
}))
vi.doMock('./browser-site-permission-prompt', () => ({
  isBrowserSitePermissionAllowed: ({ source, memory, permissions }: {
    source: { pageUrl: string | null }
    memory: typeof state.memory
    permissions: readonly string[]
  }) => {
    const origin = originOf(source.pageUrl)
    return (
      state.allowed &&
      origin !== null &&
      origin === state.allowOrigin &&
      permissions.includes('clipboard') &&
      memory.get(origin, 'clipboard') === 'allow'
    )
  },
  decideBrowserSitePermissions: async ({ requester, memory, permissions }: {
    requester: { getURL: () => string }
    memory: typeof state.memory
    permissions: readonly string[]
  }) => {
    const origin = originOf(requester.getURL())
    return (
      state.allowed &&
      permissions.includes('clipboard') &&
      origin !== null &&
      memory.get(origin, 'clipboard') === 'allow'
    )
  },
  browserSitePermissionRequestingOrigin: () => null,
  answerBrowserLocalNetworkCheck: () => false
}))
vi.doMock('../../webauthn/browser-webauthn-access', () => ({
  allowsBrowserWebAuthnPermission: () => false,
  installBrowserWebAuthnAccessHandlers: () => {}
}))

const { installBrowserSessionPermissionHandlers } = await import(
  './browser-session-permission-handlers'
)

function setup(options: { clipboardRead?: boolean } = {}) {
  let request: ((...args: unknown[]) => void) | undefined
  let check: ((...args: unknown[]) => boolean) | undefined
  installBrowserSessionPermissionHandlers(
    {
      setPermissionRequestHandler: (handler: (...args: unknown[]) => void) => {
        request = handler
      },
      setPermissionCheckHandler: (handler: (...args: unknown[]) => boolean) => {
        check = handler
      }
    } as never,
    { partition: 'persist:test', id: 'test' } as never,
    options
  )
  return { request: request!, check: check! }
}

afterEach(() => {
  state.remoteDriven = true
  state.allowed = false
  state.allowOrigin = ORIGIN
  state.notified.mockReset()
  state.memory.get.mockReset()
})

describe('remote-driven clipboard site permission', () => {
  it('allows a stored clipboard permission from a remote-driven session', async () => {
    state.allowed = true
    state.memory.get.mockReturnValue('allow')
    const { request, check } = setup()
    const webContents = { id: 7, getURL: () => ORIGIN }
    const callback = vi.fn()
    request(webContents, 'clipboard-read', callback, {
      requestingUrl: `${ORIGIN}/page`,
      isMainFrame: true
    })
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true))
    expect(state.notified).not.toHaveBeenCalled()
    expect(check(webContents, 'clipboard-read', ORIGIN, {})).toBe(true)
  })

  it('keeps denying and notifying without a stored allow', () => {
    const { request, check } = setup()
    const webContents = { id: 7, getURL: () => ORIGIN }
    const callback = vi.fn()
    request(webContents, 'clipboard-read', callback, {
      requestingUrl: `${ORIGIN}/page`,
      isMainFrame: true
    })
    expect(callback).toHaveBeenCalledWith(false)
    expect(state.notified).toHaveBeenCalledTimes(1)
    expect(check(webContents, 'clipboard-read', ORIGIN, {})).toBe(false)
  })

  it('checks stored allow before the clipboardRead:false option too', async () => {
    state.allowed = true
    state.memory.get.mockReturnValue('allow')
    state.remoteDriven = false
    const { request, check } = setup({ clipboardRead: false })
    const webContents = { id: 7, getURL: () => ORIGIN }
    const callback = vi.fn()
    request(webContents, 'clipboard-read', callback, {
      requestingUrl: `${ORIGIN}/page`,
      isMainFrame: true
    })
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true))
    expect(check(webContents, 'clipboard-read', ORIGIN, {})).toBe(true)
  })

  it('uses the tab site allow for a cross-origin iframe clipboard request', async () => {
    state.allowed = true
    state.memory.get.mockReturnValue('allow')
    const { request } = setup()
    const callback = vi.fn()
    request({ id: 7, getURL: () => ORIGIN }, 'clipboard-read', callback, {
      requestingUrl: 'https://frame.test/embed',
      isMainFrame: false
    })
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true))
    expect(state.notified).not.toHaveBeenCalled()
  })

  it('uses the tab file site allow when the frame URL resolves to no URL', async () => {
    state.allowed = true
    state.allowOrigin = 'file://'
    state.memory.get.mockReturnValue('allow')
    const { request } = setup()
    const callback = vi.fn()
    request({ id: 7, getURL: () => 'file:///tmp/note.html' }, 'clipboard-read', callback, {
      requestingUrl: 'file:///tmp/frame.html',
      isMainFrame: false
    })
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true))
    expect(state.notified).not.toHaveBeenCalled()
  })
})
