import { EventEmitter } from 'node:events'
import type { Session, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { addBrowserPagePromptViewer } from '../../guest-lifecycle/prompts/browser-page-prompt-viewers'
import { respondToStreamedBrowserPagePrompt } from '../../guest-lifecycle/prompts/browser-page-prompts'
import { installBrowserSessionPermissionHandlers } from './browser-session-permission-handlers'
import { sessionBrowserSitePermissions } from './browser-site-permission-memory'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  systemPreferences: { askForMediaAccess: async () => true }
}))

const SITE = 'https://meet.example'

function mockPage(id: number): WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler and prompts only use these members.
  const page = new EventEmitter() as unknown as WebContents
  Object.assign(page, { id, isDestroyed: () => false, getURL: () => `${SITE}/room` })
  return page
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
    vi.spyOn(browserManager, 'resolvePagePromptTarget').mockReturnValue('stream-viewers')
    const show = vi.fn()
    addBrowserPagePromptViewer(page.id, { pairedDeviceId: 'laptop', show, close() {} })
    const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installing only registers these handlers.
    const session = new EventEmitter() as unknown as Session
    Object.assign(session, {
      setPermissionRequestHandler,
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {}
    })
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
  }
)
