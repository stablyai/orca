import { describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import {
  createBrowserPageExternalOpeners,
  resolveBrowserTabExternalOpen
} from './browser-page-url-display'

describe('createBrowserPageExternalOpeners', () => {
  it('opens local web-document file URLs on local desktop panes (toolbar and page context menu) while routing http(s) to openExternalUrl', () => {
    const openExternalUrl = vi.fn()
    const openLocalFileUrl = vi.fn()
    const { resolveOpenExternal, contextMenuExternalUrl, openContextMenuExternal } =
      createBrowserPageExternalOpeners(false, [], openExternalUrl, openLocalFileUrl)

    const localUrl = 'file:///D:/Desktop/demos/fliggy-fusion-v5/index.html#/pc'
    const localOpener = resolveOpenExternal(localUrl)
    expect(localOpener).not.toBeNull()
    localOpener?.()
    expect(openLocalFileUrl).toHaveBeenCalledWith(localUrl)
    expect(openExternalUrl).not.toHaveBeenCalled()

    expect(contextMenuExternalUrl?.(localUrl)).toBe(localUrl)
    openContextMenuExternal?.(localUrl)
    expect(openLocalFileUrl).toHaveBeenCalledTimes(2)

    const webOpener = resolveOpenExternal('https://example.com/docs')
    expect(webOpener).not.toBeNull()
    webOpener?.()
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/docs')

    expect(contextMenuExternalUrl?.('https://example.com/docs')).toBe('https://example.com/docs')
    openContextMenuExternal?.('https://example.com/docs')
    expect(openExternalUrl).toHaveBeenCalledTimes(2)
  })

  it('refuses file URLs on SSH-routed panes, web clients without a local opener, blank pages, and executables', () => {
    const openExternalUrl = vi.fn()
    const openLocalFileUrl = vi.fn()

    const sshOpeners = createBrowserPageExternalOpeners(true, [], openExternalUrl, openLocalFileUrl)
    expect(
      sshOpeners.resolveOpenExternal('file:///D:/Desktop/demos/fliggy-fusion-v5/index.html#/pc')
    ).toBeNull()
    expect(
      sshOpeners.contextMenuExternalUrl?.('file:///D:/Desktop/demos/fliggy-fusion-v5/index.html')
    ).toBeNull()

    const webClientOpeners = createBrowserPageExternalOpeners(false, [], openExternalUrl)
    expect(
      webClientOpeners.resolveOpenExternal('file:///D:/Desktop/demos/fliggy-fusion-v5/index.html')
    ).toBeNull()
    expect(webClientOpeners.contextMenuExternalUrl).toBeUndefined()

    const localOpeners = createBrowserPageExternalOpeners(
      false,
      [],
      openExternalUrl,
      openLocalFileUrl
    )
    expect(localOpeners.resolveOpenExternal('about:blank')).toBeNull()
    expect(localOpeners.resolveOpenExternal(ORCA_BROWSER_BLANK_URL)).toBeNull()
    expect(localOpeners.resolveOpenExternal('file:///C:/Windows/System32/cmd.exe')).toBeNull()
    expect(localOpeners.resolveOpenExternal('file://remote-server/share/index.html')).toBeNull()
  })
})

describe('resolveBrowserTabExternalOpen', () => {
  const localHtmlUrl = 'file:///D:/Desktop/demos/fliggy-fusion-v5/index.html#/pc'

  it('enables local desktop tabs for safe local file URLs and http(s) URLs', () => {
    const openExternalUrl = vi.fn()
    const openSshRoutedUrl = vi.fn()
    const openLocalFileUrl = vi.fn()

    const openFile = resolveBrowserTabExternalOpen({
      liveUrl: localHtmlUrl,
      serverHosted: false,
      sshRouted: false,
      clientHosted: false,
      sshPortForwards: [],
      openExternalUrl,
      openSshRoutedUrl,
      openLocalFileUrl
    })
    expect(openFile).not.toBeNull()
    openFile?.()
    expect(openLocalFileUrl).toHaveBeenCalledWith(localHtmlUrl)
    expect(openExternalUrl).not.toHaveBeenCalled()

    const openHttp = resolveBrowserTabExternalOpen({
      liveUrl: 'https://example.com/page',
      serverHosted: false,
      sshRouted: false,
      clientHosted: false,
      sshPortForwards: [],
      openExternalUrl,
      openSshRoutedUrl,
      openLocalFileUrl
    })
    expect(openHttp).not.toBeNull()
    openHttp?.()
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/page')
  })

  it('disables blank, dangerous, non-allowlisted, UNC, SSH, server-hosted, client-hosted, and web-client file tabs', () => {
    const openExternalUrl = vi.fn()
    const openSshRoutedUrl = vi.fn()
    const openLocalFileUrl = vi.fn()

    const disabledLocalUrls = [
      '',
      'about:blank',
      ORCA_BROWSER_BLANK_URL,
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'file:///C:/Windows/System32/cmd.exe',
      'file:///D:/scripts/run.bat',
      'file:///D:/scripts/run.ps1',
      'file:///tmp/run.sh',
      'file:///Applications/Calculator.app',
      'file://remote-server/share/index.html'
    ]

    for (const liveUrl of disabledLocalUrls) {
      expect(
        resolveBrowserTabExternalOpen({
          liveUrl,
          serverHosted: false,
          sshRouted: false,
          clientHosted: false,
          sshPortForwards: [],
          openExternalUrl,
          openSshRoutedUrl,
          openLocalFileUrl
        })
      ).toBeNull()
    }

    // SSH-routed, server-hosted (remote-streamed), paired-server client-hosted, and web client
    const restrictedModes = [
      { serverHosted: true, sshRouted: false, clientHosted: false, openLocalFileUrl },
      { serverHosted: false, sshRouted: true, clientHosted: false, openLocalFileUrl },
      { serverHosted: false, sshRouted: false, clientHosted: true, openLocalFileUrl },
      { serverHosted: false, sshRouted: false, clientHosted: false, openLocalFileUrl: undefined }
    ]

    for (const mode of restrictedModes) {
      expect(
        resolveBrowserTabExternalOpen({
          liveUrl: localHtmlUrl,
          ...mode,
          sshPortForwards: [],
          openExternalUrl,
          openSshRoutedUrl
        })
      ).toBeNull()
    }
  })
})
