import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { addBrowserPagePromptViewer } from '../../guest-lifecycle/prompts/browser-page-prompt-viewers'
import { respondToStreamedBrowserPagePrompt } from '../../guest-lifecycle/prompts/browser-page-prompts'

const { requestSystemLocationAccess, hasSystemLocationAccess } = vi.hoisted(() => ({
  requestSystemLocationAccess: vi.fn<() => Promise<boolean>>(),
  hasSystemLocationAccess: vi.fn<() => boolean>(() => true)
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  systemPreferences: { askForMediaAccess: async () => true }
}))

vi.mock('./browser-location-access', () => ({
  hasSystemLocationAccess,
  requestSystemLocationAccess
}))

import { installBrowserSessionPermissionHandlers } from './browser-session-permission-handlers'
import { sessionBrowserSitePermissions } from './browser-site-permission-memory'
import {
  configureBrowserSitePermissionStore,
  setBrowserSitePermissionDecisions
} from './browser-site-permission-store'

const SITE = 'https://meet.example'

function mockPage(id: number, url = `${SITE}/room`): WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler and prompts only use these members.
  const page = new EventEmitter() as unknown as WebContents
  Object.assign(page, { id, isDestroyed: () => false, getURL: () => url })
  return page
}

function createFakeSession(): {
  session: Session
  setPermissionRequestHandler: ReturnType<typeof vi.fn<Session['setPermissionRequestHandler']>>
} {
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installing only registers these handlers.
  const session = new EventEmitter() as unknown as Session
  Object.assign(session, {
    setPermissionRequestHandler,
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {}
  })
  return { session, setPermissionRequestHandler }
}

it.each([
  { camera: 'block', granted: false },
  { camera: 'allow', granted: true }
] as const)(
  'answers a waiting camera and microphone request with the camera now on $camera',
  async ({ camera, granted }) => {
    const partition = `media-${camera}`
    const memory = sessionBrowserSitePermissions(partition)
    memory.set(SITE, ['camera'], 'allow')
    const page = mockPage(granted ? 411 : 412)
    const resolvePromptTargetSpy = vi
      .spyOn(browserManager, 'resolvePagePromptTarget')
      .mockReturnValue('stream-viewers')
    try {
      const show = vi.fn()
      addBrowserPagePromptViewer(page.id, { pairedDeviceId: 'laptop', show, close() {} })
      const { session, setPermissionRequestHandler } = createFakeSession()
      installBrowserSessionPermissionHandlers(
        session,
        { id: 'p', scope: 'isolated', partition, label: 'P', source: null },
        { sitePermissions: 'session' }
      )
      const answered = new Promise<boolean>((resolve) =>
        setPermissionRequestHandler.mock.calls[0][0]?.(page, 'media', resolve, {
          isMainFrame: true,
          requestingUrl: `${SITE}/room`,
          mediaTypes: ['video', 'audio']
        })
      )
      expect(show.mock.calls[0][0].details.permissions).toEqual(['microphone'])

      memory.set(SITE, ['camera'], camera)
      const { requestId } = show.mock.calls[0][0]
      await respondToStreamedBrowserPagePrompt('laptop', { requestId, answer: 'allow' })

      expect(await answered).toBe(granted)
      expect(memory.get(SITE, 'microphone')).toBe('allow')
    } finally {
      resolvePromptTargetSpy.mockRestore()
    }
  }
)

const TEST_PROFILE: BrowserSessionProfile = {
  id: 'profile-geo-test',
  scope: 'isolated',
  partition: 'persist:profile-geo-test',
  label: 'Test',
  source: null
}

describe('browser-session-permission-handlers geolocation revalidation', () => {
  let profileDir: string
  let notifyPermissionDenied: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    profileDir = mkdtempSync(join(tmpdir(), 'orca-geo-perm-test-'))
    configureBrowserSitePermissionStore(profileDir)
    notifyPermissionDenied = vi
      .spyOn(browserManager, 'notifyPermissionDenied')
      .mockImplementation(() => {})
    requestSystemLocationAccess.mockReset()
    hasSystemLocationAccess.mockReturnValue(true)
  })

  afterEach(() => {
    notifyPermissionDenied.mockRestore()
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

    const { session, setPermissionRequestHandler } = createFakeSession()
    installBrowserSessionPermissionHandlers(session, TEST_PROFILE, {})

    const decision = new Promise<boolean>((resolve) => {
      setPermissionRequestHandler.mock.calls[0][0]?.(
        mockPage(42, `${origin}/route`),
        'geolocation',
        resolve,
        {
          requestingUrl: `${origin}/route`,
          isMainFrame: true
        }
      )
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

    const { session, setPermissionRequestHandler } = createFakeSession()
    installBrowserSessionPermissionHandlers(session, TEST_PROFILE, {})

    const decision = new Promise<boolean>((resolve) => {
      setPermissionRequestHandler.mock.calls[0][0]?.(
        mockPage(43, `${origin}/route`),
        'geolocation',
        resolve,
        {
          requestingUrl: `${origin}/route`,
          isMainFrame: true
        }
      )
    })

    await expect(decision).resolves.toBe(true)
    expect(notifyPermissionDenied).not.toHaveBeenCalled()
  })
})
