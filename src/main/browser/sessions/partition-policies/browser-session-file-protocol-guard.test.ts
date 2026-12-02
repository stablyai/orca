import { mkdtemp, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isAllowedBrowserFileProtocolRequest } from './browser-session-file-protocol-guard'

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
    const siblingPagePath = join(previewDir, 'page2.html')
    const stylePath = join(nestedDir, 'style.css')
    const secretPath = join(secretDir, 'id_ed25519')
    const escapingSymlinkPath = join(previewDir, 'leak.css')

    await Promise.all([
      writeFile(indexPath, '<html></html>'),
      writeFile(siblingPagePath, '<html></html>'),
      writeFile(stylePath, 'body {}'),
      writeFile(secretPath, 'PRIVATE KEY')
    ])
    await symlink(secretPath, escapingSymlinkPath)

    const indexUrl = pathToFileURL(indexPath).href
    const siblingPageUrl = pathToFileURL(siblingPagePath).href
    const styleUrl = pathToFileURL(stylePath).href
    const secretUrl = pathToFileURL(secretPath).href
    const escapingSymlinkUrl = pathToFileURL(escapingSymlinkPath).href

    // Direct top-level user navigation (no referrer) is allowed.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: indexUrl,
        mode: 'navigate',
        destination: 'document',
        referrer: ''
      })
    ).toBe(true)

    // Same-directory subresources and link navigation are allowed.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: styleUrl,
        mode: 'no-cors',
        destination: 'style',
        referrer: indexUrl
      })
    ).toBe(true)
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: siblingPageUrl,
        mode: 'navigate',
        destination: 'document',
        referrer: indexUrl
      })
    ).toBe(true)

    // Programmatic fetch/XHR from file:// is blocked even for same-directory files.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: styleUrl,
        mode: 'cors',
        destination: '',
        referrer: indexUrl
      })
    ).toBe(false)

    // Cross-directory reads (fetch, iframe, stylesheet, window.open) are blocked.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: secretUrl,
        mode: 'no-cors',
        destination: 'iframe',
        referrer: indexUrl
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: secretUrl,
        mode: 'navigate',
        destination: 'document',
        referrer: indexUrl
      })
    ).toBe(false)

    // Symlinks escaping the preview directory are blocked.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: escapingSymlinkUrl,
        mode: 'no-cors',
        destination: 'style',
        referrer: indexUrl
      })
    ).toBe(false)

    // Web origins and no-referrer subresources cannot read file:// URLs.
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: styleUrl,
        mode: 'no-cors',
        destination: 'style',
        referrer: 'https://evil.example/'
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: styleUrl,
        mode: 'no-cors',
        destination: 'style',
        referrer: ''
      })
    ).toBe(false)
    expect(
      await isAllowedBrowserFileProtocolRequest({
        url: indexUrl,
        mode: 'navigate',
        destination: 'document',
        referrer: 'https://evil.example/'
      })
    ).toBe(false)
  })
})
