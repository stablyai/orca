import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleWillDownload } from '../../../downloads/browser-session-download-policy'
import { browserManager as manager } from '../browser-manager'
import { createDownloadItem } from '../browser-manager-test-harness'
import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'

const webContentsById = new Map<number, Electron.WebContents>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: (id: number) => webContentsById.get(id) ?? null }
}))

type MockContents = Electron.WebContents & { close: ReturnType<typeof vi.fn> }

function createMockContents(
  id: number,
  type: 'webview' | 'window',
  historyUrls: string[]
): MockContents {
  const emitter = new EventEmitter()
  Object.assign(emitter, {
    id,
    debugger: new EventEmitter(),
    mainFrame: { frameTreeNodeId: id },
    session: { id: 'session-1' },
    getType: () => type,
    getURL: () => historyUrls.at(-1) ?? '',
    getTitle: () => '',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => historyUrls.map((url) => ({ url, title: '' }))
    },
    setWindowOpenHandler: () => {},
    send: () => {},
    close: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: policy attachment and download routing only call the WebContents members mocked above.
  const contents = emitter as unknown as MockContents
  webContentsById.set(id, contents)
  return contents
}

initializeBrowserProcessUserAgent('clean')

const FILE_URL = 'https://portal.example/attachment.pdf'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the routed and refused paths only call preventDefault on the event.
const willDownloadEvent = { preventDefault: vi.fn() } as unknown as Electron.Event
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the redirect guard only reads initiator and calls preventDefault on a refused URL.
const navigationEvent = { preventDefault: vi.fn(), initiator: null } as unknown as Electron.Event

type DownloadNavigation = {
  // The main-frame navigation's start URL, then each redirect; empty when none started.
  urls?: readonly string[]
  // 'disposed-frame': the initiating frame was torn down before the listener read it.
  startedBy?: 'opener' | 'own-page' | 'disposed-frame'
  // Loads the downloader started before that never committed, such as an earlier download.
  earlierUrls?: readonly string[]
}

function startDownload(
  downloader: 'popup' | 'tab',
  downloaderHistoryUrls: string[],
  { urls = [FILE_URL], startedBy = 'opener', earlierUrls = [] }: DownloadNavigation = {}
): { downloaderContents: MockContents; item: Electron.DownloadItem } {
  const renderer = createMockContents(900, 'window', [])
  const tab = createMockContents(
    100,
    'webview',
    downloader === 'tab' ? downloaderHistoryUrls : ['https://portal.example/attachments']
  )
  const popup = createMockContents(200, 'window', downloaderHistoryUrls)
  manager.attachGuestPolicies(tab)
  manager.registerGuest({
    browserPageId: 'page-opener',
    webContentsId: tab.id,
    rendererWebContentsId: renderer.id
  })
  manager.attachGuestPolicies(popup, {
    browserTabId: 'page-opener',
    rootGuestWebContentsId: tab.id
  })
  manager.downloadClaims.claimNext(tab.id, '/tmp/out.pdf')
  const downloaderContents = downloader === 'tab' ? tab : popup
  const initiator =
    startedBy === 'disposed-frame'
      ? {
          isDestroyed: () => true,
          get top(): never {
            throw new Error('Render frame was disposed before WebFrameMain could be accessed')
          }
        }
      : {
          isDestroyed: () => false,
          top: (startedBy === 'own-page' ? downloaderContents : tab).mainFrame
        }
  const [startUrl, ...redirectUrls] = urls
  for (const url of startUrl ? [...earlierUrls, startUrl] : earlierUrls) {
    downloaderContents.emit('did-start-navigation', { frame: null, initiator }, url, false, true)
  }
  for (const url of redirectUrls) {
    downloaderContents.emit('will-redirect', navigationEvent, url, false, true)
  }
  const item = createDownloadItem({
    getFilename: vi.fn(() => 'attachment.pdf'),
    getURL: vi.fn(() => FILE_URL)
  })
  handleWillDownload(willDownloadEvent, item, downloaderContents)
  return { downloaderContents, item }
}

afterEach(() => {
  manager.unregisterAll()
  webContentsById.clear()
})

describe('download whose navigation never committed a page', () => {
  it.each([
    ['opened at the file', [], {}],
    ['opened as about:blank, then sent to the file', ['about:blank'], {}],
    ['opened at the file with a #fragment', [], { urls: [`${FILE_URL}#toolbar=0`] }],
    ['redirected to the file', [], { urls: ['https://portal.example/download?id=1', FILE_URL] }],
    [
      'sent to the file by a frame disposed before the listener ran',
      [],
      { startedBy: 'disposed-frame' }
    ]
  ] as const)('closes a blank popup %s', (_name, history, navigation) => {
    const { downloaderContents, item } = startDownload('popup', [...history], navigation)
    expect(item.setSavePath).toHaveBeenCalledWith('/tmp/out.pdf')
    expect(downloaderContents.close).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'a popup that committed a real page',
      'popup',
      ['about:blank', 'https://portal.example/viewer'],
      {}
    ],
    [
      'a script-built blank popup whose <a download> or blob saved a file unnavigated',
      'popup',
      [],
      { urls: [] }
    ],
    [
      'a blank popup script-built, then a plain link to the file',
      'popup',
      [],
      { startedBy: 'own-page' }
    ],
    [
      'a blank popup sent to the file after an earlier download',
      'popup',
      [],
      { earlierUrls: ['https://portal.example/first.pdf'] }
    ],
    [
      'a blank popup still navigating elsewhere',
      'popup',
      [],
      { urls: ['https://portal.example/other'] }
    ],
    ['a blank Orca tab', 'tab', [], {}]
  ] as const)('keeps %s', (_name, downloader, history, navigation) => {
    const { downloaderContents, item } = startDownload(downloader, [...history], navigation)
    expect(item.setSavePath).toHaveBeenCalledWith('/tmp/out.pdf')
    expect(downloaderContents.close).not.toHaveBeenCalled()
  })
})
