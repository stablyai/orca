import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

const { notifyPermissionDenied, requestSystemLocationAccess, hasSystemLocationAccess } = vi.hoisted(
  () => ({
    notifyPermissionDenied: vi.fn(),
    requestSystemLocationAccess: vi.fn<() => Promise<boolean>>(),
    hasSystemLocationAccess: vi.fn<() => boolean>(() => true)
  })
)

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpdir()
  }
}))

vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    notifyPermissionDenied,
    requestExternalAppLaunch: () => false,
    resolvePagePromptTarget: () => null
  }
}))

vi.mock('../../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  protectBrowserGuestMedia: vi.fn(),
  registerBrowserSessionNotificationGrant: vi.fn()
}))

vi.mock('../../desktop-browser-bridge/remote-cli-driven-workspaces', () => ({
  isRemoteCliDrivenGuest: () => false
}))

vi.mock('../../webauthn/browser-webauthn-access', () => ({
  allowsBrowserWebAuthnPermission: () => false,
  installBrowserWebAuthnAccessHandlers: vi.fn()
}))

vi.mock('./browser-media-access', () => ({
  hasSystemMediaAccess: () => true,
  requestSystemMediaAccess: () => Promise.resolve(true)
}))

vi.mock('./browser-location-access', () => ({
  hasSystemLocationAccess,
  requestSystemLocationAccess
}))

import { installBrowserSessionPermissionHandlers } from './browser-session-permission-handlers'
import {
  configureBrowserSitePermissionStore,
  setBrowserSitePermissionDecisions
} from './browser-site-permission-store'

type PermissionRequestHandler = Parameters<Session['setPermissionRequestHandler']>[0]

function createFakeSession(): {
  session: Session
  getRequestHandler: () => NonNullable<PermissionRequestHandler>
} {
  let requestHandler: PermissionRequestHandler = null
  const session = {
    setPermissionRequestHandler: (handler: PermissionRequestHandler) => {
      requestHandler = handler
    },
    setPermissionCheckHandler: vi.fn()
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal Session surface used by installBrowserSessionPermissionHandlers.
    session: session as unknown as Session,
    getRequestHandler: () => {
      if (!requestHandler) {
        throw new Error('Expected permission request handler to be registered')
      }
      return requestHandler
    }
  }
}

function createFakeWebContents(url: string): Electron.WebContents {
  const contents = {
    id: 42,
    getURL: () => url
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal WebContents surface used by geolocation permission requests.
  return contents as unknown as Electron.WebContents
}

const TEST_PROFILE: BrowserSessionProfile = {
  id: 'profile-geo-test',
  scope: 'isolated',
  partition: 'persist:profile-geo-test',
  label: 'Test',
  source: null
}

describe('browser-session-permission-handlers geolocation revalidation', () => {
  let profileDir: string

  beforeEach(() => {
    profileDir = mkdtempSync(join(tmpdir(), 'orca-geo-perm-test-'))
    configureBrowserSitePermissionStore(profileDir)
    notifyPermissionDenied.mockReset()
    requestSystemLocationAccess.mockReset()
    hasSystemLocationAccess.mockReturnValue(true)
  })

  afterEach(() => {
    rmSync(profileDir, { recursive: true, force: true })
  })

  it('denies a pending geolocation request if the site is switched to block while the macOS prompt is open', async () => {
    const origin = 'https://maps.example.com'
    setBrowserSitePermissionDecisions(TEST_PROFILE.id, origin, ['location'], 'allow')

    const pendingResolvers: ((granted: boolean) => void)[] = []
    requestSystemLocationAccess.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          pendingResolvers.push(resolve)
        })
    )

    const { session, getRequestHandler } = createFakeSession()
    installBrowserSessionPermissionHandlers(session, TEST_PROFILE, {})

    const decision = new Promise<boolean>((resolve) => {
      getRequestHandler()(createFakeWebContents(`${origin}/route`), 'geolocation', resolve, {
        requestingUrl: `${origin}/route`,
        isMainFrame: true
      })
    })

    await vi.waitFor(() => {
      expect(requestSystemLocationAccess).toHaveBeenCalledTimes(1)
    })

    setBrowserSitePermissionDecisions(TEST_PROFILE.id, origin, ['location'], 'block')
    const resolveSystemPrompt = pendingResolvers.shift()
    if (!resolveSystemPrompt) {
      throw new Error('Expected pending system location prompt')
    }
    resolveSystemPrompt(true)

    await expect(decision).resolves.toBe(false)
    expect(notifyPermissionDenied).not.toHaveBeenCalled()
  })

  it('grants a pending geolocation request when the site remains allowed after the macOS prompt succeeds', async () => {
    const origin = 'https://maps.example.com'
    setBrowserSitePermissionDecisions(TEST_PROFILE.id, origin, ['location'], 'allow')
    requestSystemLocationAccess.mockResolvedValue(true)

    const { session, getRequestHandler } = createFakeSession()
    installBrowserSessionPermissionHandlers(session, TEST_PROFILE, {})

    const decision = new Promise<boolean>((resolve) => {
      getRequestHandler()(createFakeWebContents(`${origin}/route`), 'geolocation', resolve, {
        requestingUrl: `${origin}/route`,
        isMainFrame: true
      })
    })

    await expect(decision).resolves.toBe(true)
    expect(notifyPermissionDenied).not.toHaveBeenCalled()
  })
})
