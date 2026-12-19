import { mkdtemp, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isAllowedBrowserFileRequest } from './browser-session-file-protocol-guard'

let tempRoot: string | null = null

afterEach(async () => {
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

describe('browser-session-file-protocol-guard', () => {
  it('allows direct top-level file navigations and same-directory subresources while blocking cross-directory reads, symlinks, and fetch/XHR', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-file-guard-'))
    const previewDir = join(tempRoot, 'preview')
    const nestedDir = join(previewDir, 'assets')
    const secretDir = join(tempRoot, 'secret')
    await Promise.all([
      mkdir(nestedDir, { recursive: true }),
      mkdir(secretDir, { recursive: true })
    ])

    const indexPath = join(previewDir, 'index.html')
    const stylePath = join(nestedDir, 'style.css')
    const secretPath = join(secretDir, 'id_ed25519')
    const escapingSymlinkPath = join(previewDir, 'leak.css')

    await Promise.all([
      writeFile(indexPath, '<html></html>'),
      writeFile(stylePath, 'body {}'),
      writeFile(secretPath, 'PRIVATE KEY')
    ])
    await symlink(secretPath, escapingSymlinkPath)

    const indexUrl = pathToFileURL(indexPath).href
    const styleUrl = pathToFileURL(stylePath).href
    const secretUrl = pathToFileURL(secretPath).href
    const escapingSymlinkUrl = pathToFileURL(escapingSymlinkPath).href

    // Top-level file:// loads are decided by who started them, not by the URL the tab still shows.
    const mainFrame = (url: string, pageUrl: string, initiatorOrigin?: string): Promise<boolean> =>
      isAllowedBrowserFileRequest({ url, resourceType: 'mainFrame', pageUrl, initiatorOrigin })
    // Orca or the user (drop, address bar, host load) has no initiator, even from a tab on a website.
    expect(await mainFrame(indexUrl, '')).toBe(true)
    expect(await mainFrame(indexUrl, 'http://localhost:3000/')).toBe(true)
    expect(await mainFrame(secretUrl, 'http://localhost:3000/')).toBe(true)
    // A file page may move its top frame only within its own folder.
    expect(await mainFrame(styleUrl, indexUrl, 'file://')).toBe(true)
    expect(await mainFrame(secretUrl, indexUrl, 'file://')).toBe(false)
    expect(await mainFrame(escapingSymlinkUrl, indexUrl, 'file://')).toBe(false)
    // A file initiator without a committed file page (e.g. an about:blank popup) gets nothing.
    for (const pageUrl of ['', 'about:blank', 'https://evil.example/']) {
      expect(await mainFrame(styleUrl, pageUrl, 'file://')).toBe(false)
    }
    // Web, opaque and extension initiators are blocked, as is an http redirect (the initiator survives it).
    for (const initiator of [
      '',
      'null',
      'https://evil.example',
      'chrome-extension://abcdefghijklmnop',
      'file://evil.example',
      'FILE://'
    ]) {
      expect(await mainFrame(indexUrl, '', initiator)).toBe(false)
      expect(await mainFrame(indexUrl, indexUrl, initiator)).toBe(false)
    }

    // Same-directory subresources (CSS, JS, images) are allowed.
    expect(
      await isAllowedBrowserFileRequest({
        url: styleUrl,
        resourceType: 'stylesheet',
        pageUrl: indexUrl
      })
    ).toBe(true)

    // Programmatic fetch/XHR on file:// is blocked even for same-directory files.
    expect(
      await isAllowedBrowserFileRequest({
        url: styleUrl,
        resourceType: 'xhr',
        pageUrl: indexUrl
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileRequest({
        url: secretUrl,
        resourceType: 'xhr',
        pageUrl: indexUrl
      })
    ).toBe(false)

    // Cross-directory subresources/iframes and escaping symlinks are blocked.
    expect(
      await isAllowedBrowserFileRequest({
        url: secretUrl,
        resourceType: 'subFrame',
        pageUrl: indexUrl
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileRequest({
        url: escapingSymlinkUrl,
        resourceType: 'stylesheet',
        pageUrl: indexUrl
      })
    ).toBe(false)

    // Web origins and pages without a file:// URL cannot load file:// subresources.
    expect(
      await isAllowedBrowserFileRequest({
        url: styleUrl,
        resourceType: 'stylesheet',
        pageUrl: 'https://evil.example/'
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileRequest({
        url: styleUrl,
        resourceType: 'stylesheet',
        pageUrl: ''
      })
    ).toBe(false)
  })

  it('scopes a directory page to that directory and allows names that start with two dots', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-file-guard-'))
    const previewDir = join(tempRoot, 'preview')
    await mkdir(previewDir, { recursive: true })
    const dottedPath = join(previewDir, '..foo.css')
    const siblingPath = join(tempRoot, 'sibling.css')
    await Promise.all([writeFile(dottedPath, 'body {}'), writeFile(siblingPath, 'body {}')])
    const indexUrl = pathToFileURL(join(previewDir, 'index.html')).href
    const directoryUrl = `${pathToFileURL(previewDir).href}/`
    const stylesheet = (url: string, pageUrl: string): Promise<boolean> =>
      isAllowedBrowserFileRequest({ url, resourceType: 'stylesheet', pageUrl })

    expect(await stylesheet(pathToFileURL(dottedPath).href, indexUrl)).toBe(true)
    expect(await stylesheet(pathToFileURL(dottedPath).href, directoryUrl)).toBe(true)
    expect(await stylesheet(pathToFileURL(siblingPath).href, directoryUrl)).toBe(false)
  })

  it('rejects a file URL on another host before resolving it, so no SMB connection opens', async () => {
    const resolved: string[] = []
    const spy = async (filePath: string): Promise<string> => {
      resolved.push(filePath)
      return filePath
    }
    for (const resourceType of ['image', 'subFrame', 'mainFrame']) {
      expect(
        await isAllowedBrowserFileRequest(
          {
            url: 'file://attacker.example/share/x.png',
            resourceType,
            pageUrl: pathToFileURL(join(tmpdir(), 'report', 'index.html')).href,
            initiatorOrigin: 'file://'
          },
          spy
        )
      ).toBe(false)
    }
    expect(resolved).toEqual([])
  })
})
