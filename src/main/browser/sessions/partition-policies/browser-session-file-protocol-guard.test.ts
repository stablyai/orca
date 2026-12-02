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
    const mainFrame = (pageUrl: string, initiatorOrigin?: string): Promise<boolean> =>
      isAllowedBrowserFileRequest({
        url: indexUrl,
        resourceType: 'mainFrame',
        pageUrl,
        initiatorOrigin
      })
    // Orca or the user (drop, address bar, host load) has no initiator, even from a tab on a website.
    expect(await mainFrame('')).toBe(true)
    expect(await mainFrame('http://localhost:3000/')).toBe(true)
    // A file page may navigate to another local page.
    expect(await mainFrame(indexUrl, 'file://')).toBe(true)
    // A web page navigating itself to file://, or an http redirect (initiator survives it), is blocked.
    expect(await mainFrame('https://evil.example/', 'https://evil.example')).toBe(false)
    expect(await mainFrame('https://evil.example/redirect', 'https://evil.example')).toBe(false)
    // So is a web page steering a blank popup it opened, or an opaque (sandboxed) origin.
    expect(await mainFrame('', 'https://evil.example')).toBe(false)
    expect(await mainFrame('', 'null')).toBe(false)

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
})
