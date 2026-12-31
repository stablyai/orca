import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_PARTITION } from '#shared/browser/browser-session-partition'
import { DOC_PREVIEW_PARTITION } from '#shared/document-preview/doc-preview-scheme'
import { installMainWindowWebviewSecurity } from './main-window-webview-security'
import { holdBrowserHubForTest, loadBrowserHubForTest } from './browser-hub-loader.test-support'

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    systemPreferences: { askForMediaAccess: async () => true },
    app: Object.assign(new Emitter(), { getPath: () => '/tmp/orca-test-userdata' }),
    ipcMain: new Emitter(),
    shell: { openExternal: vi.fn() }
  }
})
vi.mock('../../browser/hub/browser-hub-loader', () => import('./browser-hub-loader.test-support'))

class FakeHost extends EventEmitter {
  readonly id = 1
  isDestroyed = (): boolean => false
  getURL = (): string => 'file:///out/renderer/index.html'
  setWindowOpenHandler = vi.fn()
  setWebRTCIPHandlingPolicy = vi.fn()
}

function attachWebview(host: FakeHost, partition: string, src: string) {
  const event = { preventDefault: vi.fn() }
  const webPreferences: Electron.WebPreferences = { partition, preload: '/renderer-preload.js' }
  host.emit('will-attach-webview', event, webPreferences, { src })
  return event
}

describe('main window webview attach before the browser hub loads', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    loadBrowserHubForTest()
  })

  it('refuses plugin microphone requests in backend mode while allowing dictation', async () => {
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'backend')
    holdBrowserHubForTest()
    type Request = (
      host: FakeHost,
      permission: string,
      answer: (allowed: boolean) => void,
      details: object
    ) => void
    let request: Request = (_host, _permission, answer) => answer(true)
    const host = Object.assign(new FakeHost(), {
      session: {
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler(handler: Request) {
          request = handler
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host models the session and frame events used by window security.
    installMainWindowWebviewSecurity({ webContents: host } as unknown as Electron.BrowserWindow)
    const frame = { name: 'orca-plugin-panel:test', frameTreeNodeId: 2 }
    host.emit('frame-created', {}, { frame })
    const microphone = (requestingFrame: typeof frame | null) =>
      new Promise<boolean>((answer) =>
        request(host, 'media', answer, {
          isMainFrame: !requestingFrame,
          requestingFrame,
          mediaTypes: ['audio']
        })
      )
    expect(await microphone(frame)).toBe(false)
    expect(await microphone(null)).toBe(true)
    host.emit('destroyed')
  })

  it('denies browser, route and document guests until the hub policy is installed, then delegates', () => {
    holdBrowserHubForTest()
    const host = new FakeHost()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell only uses the WebContents surface FakeHost models.
    installMainWindowWebviewSecurity({ webContents: host } as unknown as Electron.BrowserWindow)

    const attempts = [
      attachWebview(host, ORCA_BROWSER_PARTITION, 'https://example.com'),
      attachWebview(host, `persist:orca-browser-v1-${'a'.repeat(64)}`, 'about:blank'),
      attachWebview(host, DOC_PREVIEW_PARTITION, 'orca-preview://grant/docs/index.html'),
      attachWebview(host, 'persist:unrecognized-partition', 'https://example.com'),
      attachWebview(host, '', 'https://example.com')
    ]
    for (const event of attempts) {
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
    }
    host.emit('did-attach-webview', {}, new FakeHost())

    const policy = { willAttach: vi.fn(), didAttach: vi.fn() }
    loadBrowserHubForTest({ installBrowserWebviewHostPolicy: () => policy })
    const afterLoad = attachWebview(host, ORCA_BROWSER_PARTITION, 'https://example.com')

    expect(afterLoad.preventDefault).not.toHaveBeenCalled()
    expect(policy.willAttach).toHaveBeenCalledTimes(1)
    expect(policy.didAttach).not.toHaveBeenCalled()
  })
})
